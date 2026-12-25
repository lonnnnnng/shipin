package hub

import "testing"

func TestCatalogStateProjection(t *testing.T) {
	s := &Store{}
	s.state.Sources = []Source{{ID: "demo", Headers: map[string]string{"X-Test": "private"}}}
	for _, status := range []string{"downloading", "queued", "failed", "completed", "paused", "canceled"} {
		s.state.Jobs = append(s.state.Jobs, Job{Status: status})
	}
	sources, active := s.CatalogState()
	if len(sources) != 1 || sources[0].Headers != nil || active != 2 {
		t.Fatal("catalog must omit headers and count only queued and downloading jobs")
	}
	sources[0].ID = "changed"
	if s.state.Sources[0].ID != "demo" || s.state.Sources[0].Headers["X-Test"] != "private" {
		t.Fatal("catalog projection modified source configuration")
	}
}
