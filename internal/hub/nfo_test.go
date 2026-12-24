package hub

import (
	"encoding/xml"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteNFOEpisodeLeavesScrapedFieldsToEmby(t *testing.T) {
	j := Job{
		Title:    "测试剧",
		Plot:     "这是整部剧的简介，不是某一集的简介",
		Year:     "2026",
		Season:   1,
		Episode:  Episode{Key: "ep-one", Name: "第01集", Number: 1},
		MediaDir: t.TempDir(),
	}
	if err := os.MkdirAll(filepath.Dir(jobPath(j)), 0755); err != nil {
		t.Fatal(err)
	}
	if err := writeNFO(j); err != nil {
		t.Fatal(err)
	}

	episodePath := strings.TrimSuffix(jobPath(j), ".mp4") + ".nfo"
	episodeNFO, err := os.ReadFile(episodePath)
	if err != nil {
		t.Fatal(err)
	}
	var episode struct {
		Title string `xml:"title"`
		Plot  string `xml:"plot"`
	}
	if err := xml.Unmarshal(episodeNFO, &episode); err != nil {
		t.Fatal(err)
	}
	if episode.Title != "" || strings.Contains(string(episodeNFO), "<title>") {
		t.Fatalf("分集 NFO 不应写入站源占位标题: %s", episodeNFO)
	}
	if episode.Plot != "" || strings.Contains(string(episodeNFO), "<plot>") {
		t.Fatalf("分集 NFO 不应写入剧集级 plot: %s", episodeNFO)
	}

	showNFO, err := os.ReadFile(filepath.Join(filepath.Dir(filepath.Dir(jobPath(j))), "tvshow.nfo"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(showNFO), "<plot>") {
		t.Fatalf("tvshow NFO 不应写入站源剧集简介: %s", showNFO)
	}
	if !strings.Contains(string(showNFO), "<tvshow>") || !strings.Contains(string(showNFO), "<title>测试剧</title>") || !strings.Contains(string(showNFO), "<year>2026</year>") {
		t.Fatalf("tvshow NFO 应保留剧名和结构: %s", showNFO)
	}
}

func TestTitleStripsUnicodeFormatCharacters(t *testing.T) {
	if got := stripFormatChars("神探之痕迹\u200e"); got != "神探之痕迹" {
		t.Fatalf("stripFormatChars 未去掉 U+200E: %q", got)
	}
	if got := safeName("神探之痕迹\u200e"); got != "神探之痕迹" {
		t.Fatalf("safeName 未去掉 U+200E: %q", got)
	}
	v := parseVideo(Source{ID: "source"}, vodRecord{ID: "1", Title: "神探之痕迹\u200e"})
	if v.Title != "神探之痕迹" {
		t.Fatalf("parseVideo 未清理标题格式字符: %q", v.Title)
	}
	j := Job{Title: "神探之痕迹\u200e", Year: "2026", MediaType: MediaTypeMovie, MediaDir: t.TempDir()}
	if strings.Contains(jobPath(j), "\u200e") {
		t.Fatalf("jobPath 仍含 U+200E: %q", jobPath(j))
	}
	if err := os.MkdirAll(filepath.Dir(jobPath(j)), 0755); err != nil {
		t.Fatal(err)
	}
	if err := writeNFO(j); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(filepath.Dir(jobPath(j)), "movie.nfo"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "\u200e") || !strings.Contains(string(data), "<title>神探之痕迹</title>") {
		t.Fatalf("movie.nfo 标题仍含格式字符: %s", data)
	}
}
