package hub

import (
	"path/filepath"
	"testing"
)

func validTestSettings(t *testing.T) Settings {
	t.Helper()
	media := filepath.Join(t.TempDir(), "tv")
	return Settings{
		SourceURL: SourceListURL, MediaDir: media, MovieDir: filepath.Join(filepath.Dir(media), "movies"),
		FFmpeg: "ffmpeg", FFprobe: "ffprobe", Workers: 2, Threads: 8, MaxAttempts: 3, CheckMinutes: 30,
	}
}

func TestSettingsAllowsCustomSourceURL(t *testing.T) {
	cfg := validTestSettings(t)
	cfg.SourceURL = "https://mirror.example/list.json"
	if err := validSettings(&cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.SourceURL != "https://mirror.example/list.json" {
		t.Fatalf("custom source URL was replaced: %q", cfg.SourceURL)
	}
	cfg.SourceURL = ""
	if err := validSettings(&cfg); err != nil || cfg.SourceURL != SourceListURL {
		t.Fatalf("empty source URL did not restore default: %q %v", cfg.SourceURL, err)
	}
	for _, raw := range []string{"ftp://mirror.example/list.json", "https://user:pass@mirror.example/list.json"} {
		cfg.SourceURL = raw
		if err := validSettings(&cfg); err == nil {
			t.Fatalf("accepted invalid source URL %q", raw)
		}
	}
}

func TestSettingsNormalizesFallbackSources(t *testing.T) {
	cfg := validTestSettings(t)
	cfg.FallbackSources = []string{" b ", "", "a", "b", "c"}
	if err := validSettings(&cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.FallbackSources) != 3 || cfg.FallbackSources[0] != "b" || cfg.FallbackSources[1] != "a" || cfg.FallbackSources[2] != "c" {
		t.Fatalf("unexpected fallback order: %#v", cfg.FallbackSources)
	}
	cfg.FallbackSources = []string{}
	if err := validSettings(&cfg); err != nil || cfg.FallbackSources == nil || len(cfg.FallbackSources) != 0 {
		t.Fatalf("explicit empty fallback list was not preserved: %#v %v", cfg.FallbackSources, err)
	}
	cfg.FallbackSources = nil
	if err := validSettings(&cfg); err != nil || cfg.FallbackSources != nil {
		t.Fatalf("automatic fallback mode was not preserved: %#v %v", cfg.FallbackSources, err)
	}
}
