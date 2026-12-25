package hub

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func sampleTransfer() Job {
	return Job{ID: "one", Title: "仙逆", Year: "2023", Season: 1, Episode: Episode{Number: 142, Name: "第142集", Key: "orig"}, SourceID: "a", VideoID: "1", Status: "failed", MediaDir: "/media"}
}
func TestAlternateTransfer(t *testing.T) {
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"code":1,"list":[{"vod_id":"2","vod_name":"仙逆","vod_year":"2023","type_name":"动漫","vod_play_from":"m3u8","vod_play_url":"第141集$https://example.org/141.m3u8#142$https://example.org/142.m3u8"}]}`)
	}))
	defer site.Close()
	store, err := OpenStore(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := NewService(store)
	defer s.cancel()
	s.CMS.Client.Transport = hlsTransport(func(req *http.Request) (*http.Response, error) {
		rec := httptest.NewRecorder()
		site.Config.Handler.ServeHTTP(rec, req)
		return rec.Result(), nil
	})
	j := sampleTransfer()
	if err = store.Update(func(st *State) error {
		st.Sources = []Source{{ID: "b", Name: "backup", Enabled: true, API: "https://backup.example/api"}}
		st.Jobs = []Job{j}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err = s.JobAction(j.ID, "fallback"); err != nil {
		t.Fatal(err)
	}
	if !store.Snapshot().Jobs[0].FallbackOnly {
		t.Fatal("manual fallback not queued")
	}
	for _, manual := range []bool{true, false} {
		j.Status = "downloading"
		j.FallbackOnly = manual
		j.Attempts = 2
		if manual {
			j.Attempts = 1
		}
		if err = store.Update(func(st *State) error { st.Jobs[0] = j; return nil }); err != nil {
			t.Fatal(err)
		}
		ep, src, err := s.resolveTransfer(context.Background(), j)
		if err != nil || src.ID != "b" || ep.URL != "https://example.org/142.m3u8" {
			t.Fatalf("%v %v %v", err, src, ep)
		}
		saved := store.Snapshot().Jobs[0]
		if saved.TransferSource != "backup" || jobPath(saved) != jobPath(j) || saved.SourceID != "a" {
			t.Fatal(saved)
		}
		if _, _, err = s.resolveTransfer(context.Background(), saved); !errors.Is(err, errNoAlternate) {
			t.Fatal("reused site", err)
		}
	}
}
func TestArchiveAndTransferGuards(t *testing.T) {
	j := sampleTransfer()
	j.Status = "completed"
	next := j
	next.SourceID = "b"
	if assignArchive([]Job{j}, &next) {
		t.Fatal("duplicate")
	}
	next.Episode = Episode{Name: "第143集", Number: 143}
	if !assignArchive([]Job{j}, &next) || filepath.Dir(jobPath(next)) != filepath.Dir(jobPath(j)) {
		t.Fatal("separate folders")
	}
	for _, name := range []string{"第142集预告", "S02E142", "第143集", "特别篇"} {
		if sameEpisode(j, Episode{Name: name}) {
			t.Fatal(name)
		}
	}
	if sameEpisode(j, Episode{Name: "第142集", Inferred: true}) {
		t.Fatal("guessed number")
	}
	v := Video{Title: j.Title, Year: "2022", SourceID: "b", Lines: []Line{{Episodes: []Episode{{Name: "142", URL: "sample"}}}}}
	if _, ok := matchTransfer(j, v); ok {
		t.Fatal("wrong year")
	}
}

func TestAlternateUsesConfiguredFallbackOrder(t *testing.T) {
	store, err := OpenStore(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := NewService(store)
	defer s.cancel()
	s.CMS.Client.Transport = hlsTransport(func(req *http.Request) (*http.Response, error) {
		rec := httptest.NewRecorder()
		rec.Header().Set("Content-Type", "application/json")
		fmt.Fprint(rec, `{"code":1,"list":[{"vod_id":"v","vod_name":"仙逆","vod_year":"2023","type_name":"动漫","vod_play_from":"m3u8","vod_play_url":"第142集$https://cdn.example/142.m3u8"}]}`)
		return rec.Result(), nil
	})
	j := sampleTransfer()
	j.Status = "downloading"
	j.Attempts = 1
	if err = store.Update(func(st *State) error {
		st.Sources = []Source{
			{ID: "a", Name: "原站", Enabled: true, API: "https://a.example/api"},
			{ID: "b", Name: "备用 B", Enabled: true, API: "https://b.example/api"},
			{ID: "c", Name: "备用 C", Enabled: true, API: "https://c.example/api"},
		}
		st.Settings.FallbackSources = []string{"c", "b"}
		st.Jobs = []Job{j}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	_, src, err := s.alternate(context.Background(), j)
	if err != nil || src.ID != "c" {
		t.Fatalf("first fallback should follow configured order: %v %v", err, src)
	}
	j.TriedSources = []string{"c"}
	_, src, err = s.alternate(context.Background(), j)
	if err != nil || src.ID != "b" {
		t.Fatalf("second fallback should use next configured source: %v %v", err, src)
	}
	if err = store.Update(func(st *State) error {
		st.Settings.FallbackSources = []string{"c"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.alternate(context.Background(), j); !errors.Is(err, errNoAlternate) {
		t.Fatalf("unselected source must not be used: %v", err)
	}
	if err = store.Update(func(st *State) error {
		st.Settings.FallbackSources = nil
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	j.TriedSources = nil
	_, src, err = s.alternate(context.Background(), j)
	if err != nil || src.ID != "b" {
		t.Fatalf("automatic fallback should use source list order: %v %v", err, src)
	}
}
