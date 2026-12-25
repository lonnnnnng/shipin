package hub

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestRecentOverview(t *testing.T) {
	s := NewService(&Store{})
	st := &s.Store.state
	for _, n := range []int64{6, 3, 5, 4, 1, 2} {
		st.Jobs = append(st.Jobs, Job{
			Status: "completed", SourceID: "site", VideoID: "vid", Season: 2,
			CompletedAt: time.Unix(n, 0), UpdatedAt: time.Unix(20-n, 0),
			Episode: Episode{Name: "正片", URL: "secret"}, Plot: "secret", Output: "secret",
		})
	}
	st.Jobs = append(st.Jobs, Job{Status: "failed", CompletedAt: time.Unix(8, 0)})
	video := Video{ID: "a", Title: "A", Lines: []Line{
		{ID: "other", Episodes: []Episode{{Number: 9, Name: "secret"}}},
		{ID: "main", Episodes: []Episode{{Number: 3, Name: "第三集", URL: "secret"}, {Number: 1, Name: "第一集"}}},
	}}
	st.Follows = []Follow{
		{Video: video, LineID: "main", CreatedAt: time.Unix(1, 0), LastUpdate: time.Unix(5, 0)},
		{Video: Video{ID: "b"}, CreatedAt: time.Unix(2, 0), LastCheck: time.Unix(8, 0), NewCount: 10},
	}
	got := s.overview().(recentOverview)
	if len(got.Downloads) != 3 || got.Downloads[0].At.Unix() != 6 || got.Downloads[1].At.Unix() != 5 || got.Downloads[2].At.Unix() != 4 {
		t.Fatalf("unexpected downloads: %+v", got.Downloads)
	}
	if len(got.Follows) != 2 || got.Follows[0].ID != "b" || len(got.Updates) != 1 || got.Updates[0].ID != "a" || got.Updates[0].Episode != "第三集" || got.Updates[0].At.Unix() != 5 {
		t.Fatalf("unexpected follows or updates: %+v", got)
	}
	raw, err := json.Marshal(got)
	if err != nil || strings.Contains(string(raw), "secret") {
		t.Fatalf("overview payload: %s, %v", raw, err)
	}
}
