package hub

import (
	"os"
	"strings"
	"testing"
)

func TestQueueEpisodesDoesNotNavigateToJobsPage(t *testing.T) {
	data, err := os.ReadFile("web/detail.js")
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	start := strings.Index(text, "$('queueEpisodes').onclick")
	if start < 0 {
		t.Fatal("queueEpisodes handler not found")
	}
	end := strings.Index(text[start:], "$('addFollow').onclick")
	if end < 0 {
		t.Fatal("addFollow handler not found")
	}
	block := text[start : start+end]
	if strings.Contains(block, "navigate(") {
		t.Fatal("确认下载后不应跳转下载队列页面")
	}
	if !strings.Contains(block, "notice(") || !strings.Contains(block, "await refresh()") {
		t.Fatal("确认下载后应在当前页提示并刷新队列计数")
	}
}

func TestPageViewCacheUsesSessionStorage(t *testing.T) {
	data, err := os.ReadFile("web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	for _, want := range []string{"LAST_SNAPSHOT_KEY", "sessionStorage.getItem(LAST_SNAPSHOT_KEY", "sessionStorage.setItem(LAST_SNAPSHOT_KEY", "restoreViewState", "window.addEventListener('pagehide', saveViewState)"} {
		if !strings.Contains(text, want) {
			t.Fatalf("页面查看缓存缺失: %s", want)
		}
	}
}
