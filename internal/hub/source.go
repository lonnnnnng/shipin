package hub

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type CMS struct{ Client *http.Client }

func NewCMS() *CMS {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	// long: 保留 Go 默认 HTTP 环境设置，拨号仍沿机器现有 DNS 和网络路由。
	transport.DialContext = safePublicDial
	return &CMS{Client: &http.Client{Timeout: 18 * time.Second, Transport: transport, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return errors.New("资源站重定向次数过多")
		}
		if err := validateSourceTarget(req.URL); err != nil {
			return errors.New("资源站重定向地址无效")
		}
		return nil
	}}}
}

func validateSourceTarget(u *url.URL) error {
	if _, err := webURL(u.String()); err != nil {
		return err
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return errors.New("资源站地址不能指向本机")
	}
	if ip, err := netip.ParseAddr(host); err == nil && !publicAddress(ip.Unmap()) {
		return errors.New("资源站地址不能指向非公网 IP")
	}
	return nil
}

func safePublicDial(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	ips := []netip.Addr{}
	if ip, parseErr := netip.ParseAddr(host); parseErr == nil {
		ips = append(ips, ip.Unmap())
	} else {
		resolved, resolveErr := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if resolveErr != nil {
			return nil, resolveErr
		}
		for _, ip := range resolved {
			ips = append(ips, ip.Unmap())
		}
	}
	if len(ips) == 0 {
		return nil, errors.New("资源站域名没有解析到地址")
	}
	for _, ip := range ips {
		// long: 系统网络可能将域名映射到 198.18/15 后透明转发；仅域名解析允许该网段，IP 字面量仍拒绝。
		if !publicAddress(ip) && !(netip.MustParsePrefix("198.18.0.0/15").Contains(ip) && net.ParseIP(host) == nil) {
			return nil, errors.New("资源站域名解析到非公网地址")
		}
	}
	dialer := net.Dialer{Timeout: 8 * time.Second}
	var lastErr error
	for _, ip := range ips {
		conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
	}
	return nil, lastErr
}

func publicAddress(ip netip.Addr) bool {
	if !ip.IsValid() || !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return false
	}
	blocked := [...]string{"100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "2001:db8::/32"}
	for _, raw := range blocked {
		if netip.MustParsePrefix(raw).Contains(ip) {
			return false
		}
	}
	return true
}

func identity(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:8]) }
func webURL(raw string) (*url.URL, error) {
	u, e := url.Parse(raw)
	if e != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil {
		return nil, errors.New("只接受不含账号的 HTTP/HTTPS 地址")
	}
	return u, nil
}
func (c *CMS) get(ctx context.Context, raw string, headers map[string]string, value any) error {
	if _, err := webURL(raw); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return errors.New("请求地址无效")
	}
	req.Header.Set("User-Agent", "shipin/0.1")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := c.Client.Do(req)
	if err != nil {
		return upstreamAPIError(ctx, "资源站连接失败或超时", err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return withAPIStatus(fmt.Errorf("资源站返回 HTTP %d", res.StatusCode), http.StatusBadGateway)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 16<<20+1))
	if err != nil {
		return withAPIStatus(errors.New("读取资源站响应失败"), http.StatusBadGateway)
	}
	if len(b) > 16<<20 {
		return withAPIStatus(errors.New("资源站响应超过 16 MiB"), http.StatusBadGateway)
	}
	b = []byte(strings.TrimPrefix(string(b), "\ufeff"))
	if json.Unmarshal(b, value) != nil {
		return withAPIStatus(errors.New("资源站未返回有效 JSON"), http.StatusBadGateway)
	}
	return nil
}
func (c *CMS) Manifest(ctx context.Context, raw string, old []Source) ([]Source, error) {
	var data map[string]struct {
		Name   string `json:"name"`
		API    string `json:"api"`
		Detail string `json:"detail"`
	}
	if err := c.get(ctx, raw, nil, &data); err != nil {
		return nil, err
	}
	previous := map[string]Source{}
	for _, s := range old {
		previous[s.ID] = s
	}
	result := []Source{}
	for id, s := range data {
		if id == "" || s.Name == "" {
			continue
		}
		if _, e := webURL(s.API); e != nil {
			continue
		}
		item := Source{ID: id, Name: s.Name, API: s.API, Detail: s.Detail, Enabled: true}
		if p, ok := previous[id]; ok {
			// long: 清单刷新只更新站点元数据，保留用户启用状态和上次检测结果。
			item = p
			item.Name, item.API, item.Detail = s.Name, s.API, s.Detail
			if p.API != s.API {
				item.CheckStatus, item.CheckError, item.LatencyMS = "", "", 0
				item.CheckedAt = time.Time{}
				item.Probe = nil
			}
		}
		result = append(result, item)
	}
	if len(result) == 0 {
		return nil, errors.New("站源清单为空或没有有效 JSON API，保留原清单")
	}
	sortSources(result)
	chooseDefaultSource(result)
	return result, nil
}

func sortSources(sources []Source) {
	// long: 已测得的延迟始终排在未知或失败项之前；同延迟用名称和 ID 保持界面稳定。
	sort.SliceStable(sources, func(i, j int) bool {
		a, b := sources[i], sources[j]
		if (a.LatencyMS > 0) != (b.LatencyMS > 0) {
			return a.LatencyMS > 0
		}
		if a.LatencyMS > 0 && a.LatencyMS != b.LatencyMS {
			return a.LatencyMS < b.LatencyMS
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return a.ID < b.ID
	})
}

func chooseDefaultSource(sources []Source) {
	selected := -1
	for i := range sources {
		if sources[i].Enabled && sources[i].Default {
			selected = i
			break
		}
	}
	if selected < 0 {
		for i := range sources {
			if sources[i].Enabled {
				selected = i
				break
			}
		}
	}
	for i := range sources {
		sources[i].Default = i == selected
	}
}

type SourceProbe struct {
	Status          string          `json:"status,omitempty"`
	Error           string          `json:"error,omitempty"`
	LatencyMS       int64           `json:"latencyMs,omitempty"`
	CheckedAt       time.Time       `json:"checkedAt"`
	Connectivity    SourceProbeStep `json:"connectivity"`
	Searchability   SourceProbeStep `json:"searchability"`
	Downloadability SourceProbeStep `json:"downloadability"`
}

type SourceProbeRequest struct {
	Method string            `json:"method"`
	URL    string            `json:"url"`
	Params map[string]string `json:"params,omitempty"`
}

type SourceProbeResponse struct {
	Status    int    `json:"status"`
	Bytes     int    `json:"bytes"`
	Truncated bool   `json:"truncated,omitempty"`
	Body      string `json:"body"`
}

type SourceProbeStep struct {
	Status     string               `json:"status"`
	Error      string               `json:"error,omitempty"`
	DurationMS int64                `json:"durationMs"`
	Request    *SourceProbeRequest  `json:"request,omitempty"`
	Response   *SourceProbeResponse `json:"response,omitempty"`
}

const probePreviewRunes = 4096

func probeBodyPreview(b []byte) (string, bool) {
	runes := []rune(string(b))
	if len(runes) <= probePreviewRunes {
		return string(b), false
	}
	return string(runes[:probePreviewRunes]), true
}

// probeRequest performs one probe request and records both sides of the wire
// so the UI can show the exact request parameters and the upstream answer.
func (c *CMS) probeRequest(ctx context.Context, s Source, values url.Values) (map[string]json.RawMessage, *SourceProbeRequest, *SourceProbeResponse, error) {
	u, err := webURL(s.API)
	if err != nil {
		return nil, nil, nil, err
	}
	q := u.Query()
	q.Set("ac", "videolist")
	params := map[string]string{"ac": "videolist"}
	for k, v := range values {
		q[k] = v
		for _, item := range v {
			params[k] = item
		}
	}
	u.RawQuery = q.Encode()
	request := &SourceProbeRequest{Method: http.MethodGet, URL: u.String(), Params: params}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, request, nil, errors.New("请求地址无效")
	}
	req.Header.Set("User-Agent", "shipin/0.1")
	for k, v := range s.Headers {
		req.Header.Set(k, v)
	}
	res, err := c.Client.Do(req)
	if err != nil {
		return nil, request, nil, upstreamAPIError(ctx, "资源站连接失败或超时", err)
	}
	defer res.Body.Close()
	b, readErr := io.ReadAll(io.LimitReader(res.Body, 16<<20+1))
	if readErr != nil {
		return nil, request, nil, withAPIStatus(errors.New("读取资源站响应失败"), http.StatusBadGateway)
	}
	preview, truncated := probeBodyPreview(b)
	response := &SourceProbeResponse{Status: res.StatusCode, Bytes: len(b), Truncated: truncated, Body: preview}
	if res.StatusCode != 200 {
		return nil, request, response, withAPIStatus(fmt.Errorf("资源站返回 HTTP %d", res.StatusCode), http.StatusBadGateway)
	}
	if len(b) > 16<<20 {
		return nil, request, response, withAPIStatus(errors.New("资源站响应超过 16 MiB"), http.StatusBadGateway)
	}
	b = []byte(strings.TrimPrefix(string(b), "\ufeff"))
	response.Body = string(b)
	if len([]rune(string(b))) > probePreviewRunes {
		response.Body, response.Truncated = probeBodyPreview(b)
	}
	var decoded map[string]json.RawMessage
	if json.Unmarshal(b, &decoded) != nil {
		return nil, request, response, withAPIStatus(errors.New("资源站未返回有效 JSON"), http.StatusBadGateway)
	}
	if decoded == nil {
		return nil, request, response, errors.New("资源站未返回 JSON 对象")
	}
	return decoded, request, response, nil
}

// probeM3U8 fetches the first episode's M3U8 URL found in a source's search
// result. A readable playlist is what turns connectivity and searchability
// into a usable source.
func (c *CMS) probeM3U8(ctx context.Context, s Source, raw string) (step SourceProbeStep) {
	started := time.Now()
	step.Status = "failed"
	defer func() { step.DurationMS = time.Since(started).Milliseconds() }()
	u, err := webURL(raw)
	if err != nil {
		step.Error = "M3U8 地址无效"
		return step
	}
	params := map[string]string{}
	for key, values := range u.Query() {
		if len(values) > 0 {
			params[key] = values[0]
		}
	}
	request := &SourceProbeRequest{Method: http.MethodGet, URL: u.String(), Params: params}
	step.Request = request
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		step.Error = "M3U8 请求地址无效"
		return step
	}
	req.Header.Set("User-Agent", "shipin/0.1")
	for k, v := range s.Headers {
		req.Header.Set(k, v)
	}
	res, err := c.Client.Do(req)
	if err != nil {
		step.Error = "M3U8 获取失败或超时"
		return step
	}
	defer res.Body.Close()
	step.Response = &SourceProbeResponse{Status: res.StatusCode}
	b, readErr := io.ReadAll(io.LimitReader(res.Body, 16<<20+1))
	if readErr != nil {
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			step.Error = fmt.Sprintf("M3U8 资源返回 HTTP %d", res.StatusCode)
		} else {
			step.Error = fmt.Sprintf("读取 M3U8 响应失败: %v", readErr)
		}
		return step
	}
	preview, truncated := probeBodyPreview(b)
	step.Response.Bytes = len(b)
	step.Response.Truncated = truncated
	step.Response.Body = preview
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		step.Error = fmt.Sprintf("M3U8 资源返回 HTTP %d", res.StatusCode)
		return step
	}
	if len(b) > 16<<20 {
		step.Error = "M3U8 文件超过 16 MiB"
		return step
	}
	body := strings.TrimSpace(strings.TrimPrefix(string(b), "\ufeff"))
	if !strings.HasPrefix(body, "#EXTM3U") {
		step.Error = "M3U8 内容不是有效的 HLS 片单"
		return step
	}
	step.Status = "ok"
	return step
}

func (c *CMS) ProbeSource(ctx context.Context, s Source) SourceProbe {
	return c.probeSource(ctx, s, nil)
}

// probeSource is ProbeSource with an optional per-stage callback. The
// callback can be called from a worker goroutine and must be safe for that.
func (c *CMS) probeSource(ctx context.Context, s Source, onStage func(stage, state string, step SourceProbeStep)) SourceProbe {
	probe := SourceProbe{CheckedAt: time.Now()}
	failConnectivity := func(err error, request *SourceProbeRequest, response *SourceProbeResponse) SourceProbe {
		probe.Status = "unreachable"
		probe.Error = err.Error()
		probe.Connectivity = SourceProbeStep{Status: "failed", Error: err.Error(), Request: request, Response: response}
		probe.Searchability = SourceProbeStep{Status: "skipped"}
		probe.Downloadability = SourceProbeStep{Status: "skipped"}
		if onStage != nil {
			onStage("connectivity", "failed", probe.Connectivity)
		}
		return probe
	}
	if onStage != nil {
		onStage("connectivity", "running", SourceProbeStep{Status: "running"})
	}
	connectStarted := time.Now()
	_, request, response, err := c.probeRequest(ctx, s, url.Values{"pg": {"1"}})
	probe.Connectivity.DurationMS = time.Since(connectStarted).Milliseconds()
	if err != nil {
		return failConnectivity(err, request, response)
	}
	probe.Connectivity = SourceProbeStep{Status: "ok", DurationMS: time.Since(connectStarted).Milliseconds(), Request: request, Response: response}
	if onStage != nil {
		onStage("connectivity", "ok", probe.Connectivity)
		onStage("searchability", "running", SourceProbeStep{Status: "running"})
	}

	started := time.Now()
	result, request, response, err := c.probeRequest(ctx, s, url.Values{"pg": {"1"}, "wd": {"斗破苍穹"}})
	finishSearch := func(status, message string) SourceProbe {
		probe.Status = status
		probe.Error = message
		probe.Searchability = SourceProbeStep{Status: "failed", Error: message, DurationMS: time.Since(started).Milliseconds(), Request: request, Response: response}
		probe.Downloadability = SourceProbeStep{Status: "skipped"}
		if onStage != nil {
			onStage("searchability", "failed", probe.Searchability)
			onStage("downloadability", "skipped", probe.Downloadability)
		}
		return probe
	}
	// long: 第一请求只判定接口可达，第二请求带 wd 验证 MacCMS 搜索协议，再用第一条可播放片源的 M3U8 判定可下载性。
	if err != nil {
		return finishSearch("unsearchable", err.Error())
	}
	var code scalar
	if raw, exists := result["code"]; exists {
		if json.Unmarshal(raw, &code) != nil || (code != "" && code != "1") {
			return finishSearch("unsearchable", "搜索接口拒绝请求")
		}
	}
	var list []vodRecord
	if raw, exists := result["list"]; !exists || string(raw) == "null" || json.Unmarshal(raw, &list) != nil {
		return finishSearch("unsearchable", "搜索接口未返回影片列表")
	}
	for _, record := range list {
		if record.ID == "" || strings.TrimSpace(record.Title) == "" {
			return finishSearch("unsearchable", "搜索结果缺少影片身份或名称")
		}
	}
	probe.Searchability = SourceProbeStep{Status: "ok", DurationMS: time.Since(started).Milliseconds(), Request: request, Response: response}
	if onStage != nil {
		onStage("searchability", "ok", probe.Searchability)
		onStage("downloadability", "running", SourceProbeStep{Status: "running"})
	}

	downloadStarted := time.Now()
	episodeURL := ""
	for _, record := range list {
		if video := parseVideo(s, record); len(video.Lines) > 0 && len(video.Lines[0].Episodes) > 0 {
			episodeURL = video.Lines[0].Episodes[0].URL
			break
		}
	}
	if episodeURL == "" {
		probe.Status = "undownloadable"
		probe.Error = "搜索结果没有可用的 M3U8 片源"
		probe.Downloadability = SourceProbeStep{Status: "failed", Error: probe.Error, DurationMS: time.Since(downloadStarted).Milliseconds()}
	} else {
		probe.Downloadability = c.probeM3U8(ctx, s, episodeURL)
		if probe.Downloadability.Status != "ok" {
			probe.Status = "undownloadable"
			probe.Error = probe.Downloadability.Error
		} else {
			probe.Status = "ok"
		}
	}
	if probe.Status == "ok" {
		probe.LatencyMS = time.Since(started).Milliseconds()
		if probe.LatencyMS < 1 {
			probe.LatencyMS = 1
		}
	}
	if onStage != nil {
		onStage("downloadability", probe.Downloadability.Status, probe.Downloadability)
	}
	return probe
}

type scalar string

func (s *scalar) UnmarshalJSON(b []byte) error {
	if string(b) == "null" {
		*s = ""
		return nil
	}
	var v string
	if len(b) > 0 && b[0] == '"' {
		if e := json.Unmarshal(b, &v); e != nil {
			return e
		}
	} else {
		v = string(b)
	}
	*s = scalar(v)
	return nil
}

type vodRecord struct {
	ID      scalar `json:"vod_id"`
	Title   string `json:"vod_name"`
	Kind    string `json:"type_name"`
	Year    scalar `json:"vod_year"`
	Remarks string `json:"vod_remarks"`
	Poster  string `json:"vod_pic"`
	Plot    string `json:"vod_content"`
	From    string `json:"vod_play_from"`
	URLs    string `json:"vod_play_url"`
}
type vodClass struct {
	ID   scalar `json:"type_id"`
	Name string `json:"type_name"`
}
type cmsResponse struct {
	Code      scalar      `json:"code"`
	Page      scalar      `json:"page"`
	PageCount scalar      `json:"pagecount"`
	Class     []vodClass  `json:"class"`
	List      []vodRecord `json:"list"`
}

type HomeResult struct {
	Source  Source     `json:"source"`
	Videos  []Video    `json:"videos"`
	Classes []vodClass `json:"classes"`
	Page    int        `json:"page"`
	HasMore bool       `json:"hasMore"`
}

func (c *CMS) Home(ctx context.Context, source Source, page int, typeID string) (HomeResult, error) {
	values := url.Values{"pg": {strconv.Itoa(page)}}
	if typeID != "" {
		values.Set("t", typeID)
	}
	r, err := c.query(ctx, source, "videolist", values)
	if err != nil {
		return HomeResult{}, err
	}
	result := HomeResult{Source: Source{ID: source.ID, Name: source.Name}, Videos: []Video{}, Classes: r.Class, Page: page}
	for _, item := range r.List {
		if item.ID != "" && strings.TrimSpace(item.Title) != "" {
			result.Videos = append(result.Videos, parseVideo(source, item))
		}
	}
	pages, _ := strconv.Atoi(string(r.PageCount))
	result.HasMore = (pages > 0 && page < pages) || (pages == 0 && len(r.List) >= 20)
	if page == 1 && len(result.Classes) == 0 {
		// long: 分类接口失败不阻断首页影片；部分站点把分类放在独立的 ac=list 响应中。
		if categories, categoryErr := c.query(ctx, source, "list", url.Values{"pg": {"1"}}); categoryErr == nil {
			result.Classes = categories.Class
		}
	}
	return result, nil
}

var tags = regexp.MustCompile(`<[^>]*>`)
var numberLabel = regexp.MustCompile(`(?i)^(?:第\s*)?(\d+)(?:\s*[集话期]|$)`)
var seasonLabel = regexp.MustCompile(`(?i)^S\d+E(\d+)`)

func episodeNumber(name string, index int) int {
	m := seasonLabel.FindStringSubmatch(name)
	if m == nil {
		m = numberLabel.FindStringSubmatch(name)
	}
	if len(m) > 1 {
		n, _ := strconv.Atoi(m[1])
		if n > 0 && n <= 100000 {
			return n
		}
	}
	return index + 1
}
func parseVideo(s Source, r vodRecord) Video {
	v := Video{SourceID: s.ID, SourceName: s.Name, ID: string(r.ID), Title: stripFormatChars(html.UnescapeString(r.Title)), Kind: r.Kind, Year: string(r.Year), Remarks: r.Remarks, Poster: r.Poster, Plot: html.UnescapeString(tags.ReplaceAllString(r.Plot, "")), Lines: []Line{}}
	names := strings.Split(strings.NewReplacer("|||", "$$$", ",", "$$$").Replace(r.From), "$$$")
	occurrences := map[string]int{}
	for i, group := range strings.Split(r.URLs, "$$$") {
		name := "线路 " + strconv.Itoa(i+1)
		if i < len(names) && strings.TrimSpace(names[i]) != "" {
			name = strings.TrimSpace(names[i])
		}
		occurrences[name]++
		line := Line{ID: identity(name + ":" + strconv.Itoa(occurrences[name])), Name: name, Episodes: []Episode{}}
		seen := map[string]int{}
		for j, entry := range strings.Split(group, "#") {
			label, raw, ok := strings.Cut(entry, "$")
			if !ok {
				continue
			}
			label = strings.TrimSpace(label)
			raw = strings.TrimSpace(raw)
			if strings.HasPrefix(raw, "//") {
				raw = "https:" + raw
			}
			u, e := webURL(raw)
			if e != nil || !strings.Contains(strings.ToLower(u.Path), ".m3u8") {
				continue
			}
			inferred := label == ""
			if inferred {
				label = fmt.Sprintf("第%d集", j+1)
			}
			stable := strings.ToLower(strings.Join(strings.Fields(label), ""))
			seen[stable]++
			key := identity(stable)
			if seen[stable] > 1 {
				// long: 重名集按出现顺序区分，签名 URL 更新时追更仍能识别同一集。
				key = identity(stable + "\x00" + strconv.Itoa(seen[stable]))
			}
			line.Episodes = append(line.Episodes, Episode{Inferred: inferred, Key: key, Name: label, Number: episodeNumber(label, j), URL: raw})
		}
		if len(line.Episodes) > 0 {
			v.Lines = append(v.Lines, line)
		}
	}
	sort.SliceStable(v.Lines, func(i, j int) bool {
		return strings.Contains(strings.ToLower(v.Lines[i].Name), "m3u8") && !strings.Contains(strings.ToLower(v.Lines[j].Name), "m3u8")
	})
	return v
}

func (c *CMS) query(ctx context.Context, s Source, action string, values url.Values) (cmsResponse, error) {
	var result cmsResponse
	u, e := webURL(s.API)
	if e != nil {
		return result, e
	}
	q := u.Query()
	q.Set("ac", action)
	for k, v := range values {
		q[k] = v
	}
	u.RawQuery = q.Encode()
	e = c.get(ctx, u.String(), s.Headers, &result)
	if e == nil && result.Code != "" && result.Code != "1" {
		e = withAPIStatus(errors.New("资源站拒绝请求"), http.StatusBadGateway)
	}
	return result, e
}
func (c *CMS) Detail(ctx context.Context, s Source, id string) (Video, error) {
	for _, action := range []string{"detail", "videolist"} {
		r, e := c.query(ctx, s, action, url.Values{"ids": {id}})
		if e != nil {
			if action == "videolist" {
				return Video{}, e
			}
			continue
		}
		for _, v := range r.List {
			if string(v.ID) == id {
				return parseVideo(s, v), nil
			}
		}
	}
	return Video{}, errors.New("资源站没有返回该影片详情")
}

type SearchResult struct {
	Videos []Video           `json:"videos"`
	Errors map[string]string `json:"errors"`
	Pages  map[string]int    `json:"pages"`
}

// long: 流式搜索事件：每个站源返回后立即推给前端，避免等待全部源完成才显示结果。
type SearchEvent struct {
	Done       bool              `json:"done,omitempty"`
	Total      int               `json:"total,omitempty"`
	Videos     []Video           `json:"videos,omitempty"`
	SourceID   string            `json:"sourceId,omitempty"`
	SourceName string            `json:"sourceName,omitempty"`
	Count      int               `json:"count,omitempty"`
	Error      string            `json:"error,omitempty"`
	PageCount  int               `json:"pageCount,omitempty"`
	Errors     map[string]string `json:"errors,omitempty"`
	Pages      map[string]int    `json:"pages,omitempty"`
}

// long: 与 Search 相同的并发限制和去重排序，但通过 onResult 回调在每个站源完成时立即上报，onResult 在独立 goroutine 中被调用。
func (c *CMS) SearchStream(ctx context.Context, sources []Source, keyword string, page int, onResult func(SourceID string, sourceName string, videos []Video, pageCount int, err error)) int {
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)
	total := 0
	for _, s := range sources {
		if !s.Enabled {
			continue
		}
		total++
		wg.Add(1)
		go func(s Source) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				onResult(s.ID, s.Name, nil, 0, ctx.Err())
				return
			}
			defer func() { <-sem }()
			r, e := c.query(ctx, s, "videolist", url.Values{"wd": {keyword}, "pg": {strconv.Itoa(page)}})
			if e != nil {
				onResult(s.ID, s.Name, nil, 0, e)
				return
			}
			n, _ := strconv.Atoi(string(r.PageCount))
			videos := make([]Video, 0, len(r.List))
			for _, v := range r.List {
				videos = append(videos, parseVideo(s, v))
			}
			onResult(s.ID, s.Name, videos, n, nil)
		}(s)
	}
	// long: 等全部回调完成后再返回，调用方此时才能发送收尾事件。
	wg.Wait()
	return total
}

func (c *CMS) Search(ctx context.Context, sources []Source, keyword string, page int) SearchResult {
	result := SearchResult{Videos: []Video{}, Errors: map[string]string{}, Pages: map[string]int{}}
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)
	for _, s := range sources {
		if !s.Enabled {
			continue
		}
		wg.Add(1)
		go func(s Source) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()
			r, e := c.query(ctx, s, "videolist", url.Values{"wd": {keyword}, "pg": {strconv.Itoa(page)}})
			mu.Lock()
			defer mu.Unlock()
			if e != nil {
				result.Errors[s.Name] = e.Error()
				return
			}
			n, _ := strconv.Atoi(string(r.PageCount))
			result.Pages[s.ID] = n
			for _, v := range r.List {
				result.Videos = append(result.Videos, parseVideo(s, v))
			}
		}(s)
	}
	wg.Wait()
	sort.SliceStable(result.Videos, func(i, j int) bool {
		a, b := result.Videos[i], result.Videos[j]
		if a.SourceID != b.SourceID {
			return a.SourceID < b.SourceID
		}
		return a.ID < b.ID
	})
	return result
}

func findLine(v Video, id string) (Line, error) {
	for _, l := range v.Lines {
		if l.ID == id {
			return l, nil
		}
	}
	return Line{}, errors.New("线路已失效，请重新选择")
}
