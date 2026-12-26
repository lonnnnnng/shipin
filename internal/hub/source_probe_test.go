package hub

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestProbeSourceCapturesStructuredTraffic(t *testing.T) {
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/play/index.m3u8" {
			_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST\n"))
			return
		}
		if r.URL.Query().Get("wd") == "斗破苍穹" {
			_, _ = fmt.Fprintf(w, `{"code":1,"list":[{"vod_id":"7","vod_name":"测试影片","vod_play_url":"第1集$%s/play/index.m3u8?token=xyz"}]}`, server.URL)
			return
		}
		_, _ = w.Write([]byte(`{"code":1,"pagecount":2,"list":[{"vod_id":"7","vod_name":"测试影片"}]}`))
	}))
	defer server.Close()
	probe := localTestCMS().ProbeSource(context.Background(), Source{API: server.URL + "/api.php/provide/vod?token=abc"})
	if probe.Status != "ok" || probe.Error != "" || probe.CheckedAt.IsZero() {
		t.Fatalf("probe status: %+v", probe)
	}
	if probe.Connectivity.Status != "ok" || probe.Searchability.Status != "ok" || probe.Downloadability.Status != "ok" {
		t.Fatalf("step status: %+v", probe)
	}
	cq, err := url.Parse(probe.Connectivity.Request.URL)
	if err != nil || probe.Connectivity.Request.Method != "GET" || cq.Query().Get("ac") != "videolist" || cq.Query().Get("pg") != "1" || cq.Query().Get("wd") != "" || cq.Query().Get("token") != "abc" {
		t.Fatalf("connectivity request: %+v %v", probe.Connectivity.Request, err)
	}
	sq, _ := url.Parse(probe.Searchability.Request.URL)
	if sq.Query().Get("wd") != "斗破苍穹" || probe.Searchability.Request.Params["wd"] != "斗破苍穹" || probe.Connectivity.Request.Params["pc"] != "" {
		t.Fatalf("search request params: %+v", probe.Searchability.Request)
	}
	if probe.Connectivity.Response == nil || probe.Connectivity.Response.Status != 200 || probe.Connectivity.Response.Bytes == 0 || !strings.Contains(probe.Connectivity.Response.Body, "测试影片") {
		t.Fatalf("connectivity response: %+v", probe.Connectivity.Response)
	}
	if probe.Searchability.Response == nil || probe.Searchability.Response.Status != 200 || !strings.Contains(probe.Searchability.Response.Body, "vod_play_url") {
		t.Fatalf("search response: %+v", probe.Searchability.Response)
	}
	if probe.Downloadability.Request == nil || probe.Downloadability.Request.Method != "GET" || !strings.HasSuffix(probe.Downloadability.Request.URL, "/play/index.m3u8?token=xyz") || probe.Downloadability.Request.Params["token"] != "xyz" {
		t.Fatalf("download request: %+v", probe.Downloadability.Request)
	}
	if probe.Downloadability.Response == nil || probe.Downloadability.Response.Status != 200 || !strings.Contains(probe.Downloadability.Response.Body, "#EXTM3U") {
		t.Fatalf("download response: %+v", probe.Downloadability.Response)
	}
}

func TestProbeSourceReportsFailedStepDetail(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte("gateway down"))
	}))
	defer server.Close()
	probe := localTestCMS().ProbeSource(context.Background(), Source{API: server.URL})
	if probe.Status != "unreachable" || probe.Connectivity.Status != "failed" || !strings.Contains(probe.Connectivity.Error, "HTTP 503") {
		t.Fatalf("failed connectivity: %+v", probe)
	}
	if probe.Connectivity.Response == nil || probe.Connectivity.Response.Status != 503 || probe.Connectivity.Response.Body != "gateway down" {
		t.Fatalf("failed response detail: %+v", probe.Connectivity.Response)
	}
	if probe.Searchability.Status != "skipped" || probe.Searchability.Request != nil || probe.Downloadability.Status != "skipped" {
		t.Fatalf("later steps should be skipped: %+v %+v", probe.Searchability, probe.Downloadability)
	}
}

func TestProbeSourceReportsFailedM3U8AsUndownloadable(t *testing.T) {
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/bad.m3u8" {
			time.Sleep(10 * time.Millisecond)
			http.NotFound(w, r)
			return
		}
		_, _ = fmt.Fprintf(w, `{"code":1,"list":[{"vod_id":"7","vod_name":"测试影片","vod_play_url":"第1集$%s/bad.m3u8"}]}`, server.URL)
	}))
	defer server.Close()
	probe := localTestCMS().ProbeSource(context.Background(), Source{API: server.URL})
	if probe.Status != "undownloadable" || probe.Error == "" || probe.Searchability.Status != "ok" || probe.Downloadability.Status != "failed" || !strings.Contains(probe.Downloadability.Error, "HTTP 404") {
		t.Fatalf("undownloadable probe: %+v", probe)
	}
	if probe.Downloadability.Request == nil || probe.Downloadability.Response == nil || probe.Downloadability.Response.Status != 404 {
		t.Fatalf("download step detail: %+v", probe.Downloadability)
	}
	if probe.Downloadability.DurationMS <= 0 {
		t.Fatalf("download duration was not recorded: %+v", probe.Downloadability)
	}
}

func TestProbeSourceRejectsInvalidPlaylistBody(t *testing.T) {
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/not-playlist.m3u8" {
			_, _ = w.Write([]byte("<html>not a playlist</html>"))
			return
		}
		_, _ = fmt.Fprintf(w, `{"code":1,"list":[{"vod_id":"7","vod_name":"测试影片","vod_play_url":"第1集$%s/not-playlist.m3u8"}]}`, server.URL)
	}))
	defer server.Close()
	probe := localTestCMS().ProbeSource(context.Background(), Source{API: server.URL})
	if probe.Status != "undownloadable" || probe.Downloadability.Status != "failed" || !strings.Contains(probe.Downloadability.Error, "不是有效的 HLS 片单") {
		t.Fatalf("invalid playlist probe: %+v", probe)
	}
}

func TestProbeSourceRejectsSearchWithoutM3U8(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"code":1,"list":[{"vod_id":"7","vod_name":"测试影片","vod_play_url":"第1集$https://example.com/video.mp4"}]}`))
	}))
	defer server.Close()
	probe := localTestCMS().ProbeSource(context.Background(), Source{API: server.URL})
	if probe.Status != "undownloadable" || probe.Searchability.Status != "ok" || probe.Downloadability.Status != "failed" || probe.Downloadability.Request != nil {
		t.Fatalf("no-m3u8 probe: %+v", probe)
	}
}

func TestCheckSourcesStreamReportsStagesAndRunsInParallel(t *testing.T) {
	var active, peak int32
	var servers []*httptest.Server
	for i := 0; i < 4; i++ {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/play.m3u8" {
				_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST\n"))
				return
			}
			now := atomic.AddInt32(&active, 1)
			for {
				old := atomic.LoadInt32(&peak)
				if now <= old || atomic.CompareAndSwapInt32(&peak, old, now) {
					break
				}
			}
			defer atomic.AddInt32(&active, -1)
			time.Sleep(25 * time.Millisecond)
			if r.URL.Query().Get("wd") != "" {
				_, _ = fmt.Fprintf(w, `{"code":1,"list":[{"vod_id":"7","vod_name":"测试影片","vod_play_url":"第1集$http://%s/play.m3u8"}]}`, r.Host)
				return
			}
			_, _ = w.Write([]byte(`{"code":1,"list":[]}`))
		}))
		servers = append(servers, server)
		defer server.Close()
	}
	store, err := OpenStore(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.Update(func(st *State) error {
		for i, server := range servers {
			st.Sources = append(st.Sources, Source{ID: "parallel-" + string(rune('a'+i)), Name: "并行源" + string(rune('A'+i)), API: server.URL, Enabled: true})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	service := NewService(store)
	service.CMS = localTestCMS()
	var events []SourceCheckEvent
	var mu sync.Mutex
	summary, err := service.CheckSourcesStream(context.Background(), func(event SourceCheckEvent) {
		mu.Lock()
		events = append(events, event)
		mu.Unlock()
	})
	if err != nil || summary.Total != 4 || summary.Available != 4 {
		t.Fatalf("summary: %+v %v", summary, err)
	}
	if atomic.LoadInt32(&peak) < 2 {
		t.Fatalf("probe did not run in parallel, peak=%d", peak)
	}
	bySource := map[string]map[string]bool{}
	for _, event := range events {
		if event.Stage == "start" {
			if event.Total != 4 || event.Parallel != sourceCheckParallel {
				t.Fatalf("start event: %+v", event)
			}
			continue
		}
		if event.SourceID == "" {
			continue
		}
		if bySource[event.SourceID] == nil {
			bySource[event.SourceID] = map[string]bool{}
		}
		bySource[event.SourceID][event.Stage+"/"+event.State] = true
		if event.Stage == "complete" && (event.Probe == nil || event.Probe.Connectivity.Request == nil) {
			t.Fatalf("complete event lacks probe detail: %+v", event)
		}
	}
	if len(bySource) != 4 {
		t.Fatalf("events for %d sources, want 4", len(bySource))
	}
	for id, stages := range bySource {
		for _, want := range []string{"queued/", "connectivity/running", "connectivity/ok", "searchability/running", "searchability/ok", "downloadability/running", "downloadability/ok", "complete/ok"} {
			if !stages[want] {
				t.Fatalf("%s missing %s: %+v", id, want, stages)
			}
		}
	}
	for _, source := range store.Snapshot().Sources {
		if source.Probe == nil || source.Probe.Connectivity.Request == nil || source.Probe.Searchability.Response == nil || source.Probe.Downloadability.Response == nil || source.CheckedAt.IsZero() {
			t.Fatalf("probe was not persisted: %+v", source)
		}
	}
}

func TestCheckSourcesStreamHTTPEventWire(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/play.m3u8" {
			_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST\n"))
			return
		}
		if r.URL.Query().Get("wd") != "" {
			_, _ = fmt.Fprintf(w, `{"code":1,"list":[{"vod_id":"7","vod_name":"测试影片","vod_play_url":"第1集$http://%s/play.m3u8"}]}`, r.Host)
			return
		}
		_, _ = w.Write([]byte(`{"code":1,"list":[]}`))
	}))
	defer server.Close()
	store, err := OpenStore(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.Update(func(st *State) error {
		st.Sources = []Source{{ID: "wire", Name: "线源", API: server.URL, Enabled: true}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	service := NewService(store)
	service.CMS = localTestCMS()
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/sources/check/stream", nil)
	service.Handler().ServeHTTP(recorder, request)
	if recorder.Code != 200 {
		t.Fatalf("status %d: %s", recorder.Code, recorder.Body.String())
	}
	var eventNames = map[string]bool{}
	var sawCompleteProbe bool
	for _, line := range strings.Split(recorder.Body.String(), "\n") {
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var event map[string]any
		if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &event); err != nil {
			t.Fatalf("bad event %q: %v", line, err)
		}
		if event["stage"] != nil {
			eventNames[event["stage"].(string)] = true
		}
		if event["stage"] == "complete" {
			probe, _ := event["probe"].(map[string]any)
			if probe != nil && probe["connectivity"] != nil && probe["searchability"] != nil && probe["downloadability"] != nil {
				sawCompleteProbe = true
			}
		}
	}
	for _, name := range []string{"start", "queued", "connectivity", "searchability", "downloadability", "complete"} {
		if !eventNames[name] {
			t.Fatalf("missing stage %q in SSE: %s", name, recorder.Body.String())
		}
	}
	if !sawCompleteProbe {
		t.Fatal("complete event missing nested probe")
	}
}
