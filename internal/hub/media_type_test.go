package hub

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInferMediaType(t *testing.T) {
	cases := []struct {
		kind, remarks, epName string
		epCount               int
		want                  string
	}{
		{"剧情片", "正片", "正片", 1, MediaTypeMovie},
		{"科幻片", "正片", "正片", 1, MediaTypeMovie},
		{"动漫电影", "正片", "正片", 1, MediaTypeMovie},
		{"国产剧", "全12集", "第01集", 12, MediaTypeSeries},
		{"国产动漫", "全26集", "第1集", 26, MediaTypeSeries},
		{"大陆综艺", "更新至20261220期", "第1期", 10, MediaTypeSeries},
		{"", "正片", "正片", 1, MediaTypeMovie},
		{"", "", "第1集", 2, MediaTypeSeries},
	}
	for _, tc := range cases {
		if got := inferMediaType(tc.kind, tc.remarks, tc.epCount, tc.epName); got != tc.want {
			t.Fatalf("inferMediaType(%q, %q, %d, %q) = %q, want %q", tc.kind, tc.remarks, tc.epCount, tc.epName, got, tc.want)
		}
	}
}

func TestMovieJobPathAndNFO(t *testing.T) {
	job := Job{ID: "job-movie", SourceID: "source", VideoID: "video", Title: "三大队", Year: "2023",
		Plot: "电影简介", MediaType: MediaTypeMovie, Season: 1,
		Episode: Episode{Key: "ep", Name: "正片", Number: 1}, MediaDir: t.TempDir()}
	path := jobPath(job)
	if filepath.Base(path) != "三大队 (2023).mp4" || !strings.HasPrefix(filepath.Base(filepath.Dir(path)), "三大队 (2023) [") {
		t.Fatalf("电影路径未按电影布局：%s", path)
	}
	if strings.Contains(path, "Season") {
		t.Fatalf("电影路径不应包含 Season：%s", path)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := writeNFO(job); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(filepath.Dir(path), "movie.nfo"))
	if err != nil {
		t.Fatal(err)
	}
	var nfo struct {
		Title string `xml:"title"`
		Year  string `xml:"year"`
		Plot  string `xml:"plot"`
	}
	if err := xml.Unmarshal(data, &nfo); err != nil {
		t.Fatal(err)
	}
	if nfo.Title != "三大队" || nfo.Year != "2023" || !strings.Contains(string(data), "<movie>") {
		t.Fatalf("电影 NFO 内容不对：%s", data)
	}
	if nfo.Plot != "" || strings.Contains(string(data), "<plot") {
		t.Fatalf("电影 NFO 不应写站源简介，简介交给 Emby 刮削：%s", data)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(path), "tvshow.nfo")); !os.IsNotExist(err) {
		t.Fatalf("电影不应写 tvshow.nfo: %v", err)
	}
}

func TestQueueResolvesMovieMediaTypeAndDirectory(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"code": 1, "list": []map[string]string{{
			"vod_id": "41856", "vod_name": "三大队", "vod_year": "2023", "type_name": "剧情片",
			"vod_remarks": "正片", "vod_content": "电影简介", "vod_play_from": "线路一",
			"vod_play_url": "正片$https://cdn.example/movie.m3u8",
		}}})
	}))
	defer server.Close()
	store, err := OpenStore(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.Update(func(st *State) error {
		st.Sources = []Source{{ID: "source", Name: "测试源", API: server.URL, Enabled: true}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	service := NewService(store)
	service.CMS = localTestCMS()
	v, err := service.Detail(context.Background(), "source", "41856")
	if err != nil {
		t.Fatal(err)
	}
	n, err := service.Queue(context.Background(), Selection{SourceID: "source", VideoID: "41856", LineID: v.Lines[0].ID,
		Keys: []string{v.Lines[0].Episodes[0].Key}, Season: 1})
	if err != nil || n != 1 {
		t.Fatalf("queue: %d %v", n, err)
	}
	job := store.Snapshot().Jobs[0]
	if job.MediaType != MediaTypeMovie || job.MediaDir != store.Snapshot().Settings.MovieDir {
		t.Fatalf("电影类型未落盘或未选电影目录: %+v", job)
	}
	if strings.Contains(jobPath(job), "Season") {
		t.Fatalf("电影 job 不应使用剧集路径: %s", jobPath(job))
	}
}

func TestQueueExplicitSeriesOverrideWins(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"code": 1, "list": []map[string]string{{
			"vod_id": "1", "vod_name": "测试片", "type_name": "剧情片", "vod_play_from": "线路一",
			"vod_play_url": "正片$https://cdn.example/movie.m3u8",
		}}})
	}))
	defer server.Close()
	store, err := OpenStore(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if err := store.Update(func(st *State) error {
		st.Sources = []Source{{ID: "source", Name: "测试源", API: server.URL, Enabled: true}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	service := NewService(store)
	service.CMS = localTestCMS()
	v, err := service.Detail(context.Background(), "source", "1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.Queue(context.Background(), Selection{SourceID: "source", VideoID: "1", LineID: v.Lines[0].ID,
		Keys: []string{v.Lines[0].Episodes[0].Key}, Season: 1, MediaType: MediaTypeSeries}); err != nil {
		t.Fatal(err)
	}
	if job := store.Snapshot().Jobs[0]; job.MediaType != MediaTypeSeries || job.MediaDir != store.Snapshot().Settings.MediaDir {
		t.Fatalf("手动选择剧集未覆盖自动识别: %+v", job)
	}
}
