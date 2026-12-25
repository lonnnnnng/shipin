package hub

import (
	"context"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var explicitEpisode = regexp.MustCompile(`(?i)^(?:S([0-9]+)E|第\s*)?([0-9]+)\s*[集话]?$`)
var releaseYear = regexp.MustCompile(`^[12][0-9]{3}$`)

// Never infer the episode from playlist position: sites may reverse or omit episodes.
func sameEpisode(j Job, ep Episode) bool {
	if ep.Inferred {
		return false
	}
	m := explicitEpisode.FindStringSubmatch(strings.TrimSpace(ep.Name))
	if m == nil {
		return false
	}
	n, _ := strconv.Atoi(m[2])
	season, _ := strconv.Atoi(m[1])
	return n > 0 && n == j.Episode.Number && (m[1] == "" || season == j.Season)
}
func canFallback(j Job) bool {
	return j.MediaType != MediaTypeMovie && strings.TrimSpace(j.Title) != "" && releaseYear.MatchString(j.Year) && sameEpisode(j, j.Episode)
}
func matchTransfer(j Job, v Video) (Episode, bool) {
	if !canFallback(j) || v.SourceID == j.SourceID || v.Year != j.Year || strings.TrimSpace(v.Title) != strings.TrimSpace(j.Title) {
		return Episode{}, false
	}
	for _, l := range v.Lines {
		var found Episode
		count := 0
		for _, ep := range l.Episodes {
			if sameEpisode(j, ep) {
				found = ep
				count++
			}
		}
		if count == 1 && found.URL != "" && inferMediaType(v.Kind, v.Remarks, len(l.Episodes), found.Name) == MediaTypeSeries {
			return found, true
		}
	}
	return Episode{}, false
}

// Change only the transfer URL and headers. Publication, NFO, receipts and follow identity stay original.
func (s *Service) resolveTransfer(ctx context.Context, j Job) (Episode, Source, error) {
	if (j.FallbackOnly || j.Attempts > 1) && canFallback(j) {
		ep, src, err := s.alternate(ctx, j)
		if err == nil {
			return ep, src, nil
		}
		if ctx.Err() != nil || j.FallbackOnly || len(j.TriedSources) > 0 || !errors.Is(err, errNoAlternate) {
			return Episode{}, Source{}, err
		}
	}
	src, err := s.source(j.SourceID)
	if err != nil {
		return Episode{}, Source{}, err
	}
	v, err := s.CMS.Detail(ctx, src, j.VideoID)
	if err != nil {
		return Episode{}, Source{}, err
	}
	line, err := findLine(v, j.LineID)
	if err != nil {
		return Episode{}, Source{}, err
	}
	for _, ep := range line.Episodes {
		if ep.Key == j.Episode.Key && ep.URL != "" {
			return ep, src, nil
		}
	}
	return Episode{}, Source{}, errors.New("该分集已从资源站移除，请重新选择线路")
}

var errNoAlternate = errors.New("未找到其他启用站点的同名同年份匹配分集")

func (s *Service) alternate(parent context.Context, j Job) (Episode, Source, error) {
	ctx, cancel := context.WithTimeout(parent, 25*time.Second)
	defer cancel()
	skip := map[string]bool{j.SourceID: true}
	for _, id := range j.TriedSources {
		skip[id] = true
	}
	var sources []Source
	byID := map[string]Source{}
	for _, src := range s.Store.Snapshot().Sources {
		if src.Enabled && !skip[src.ID] {
			sources = append(sources, src)
			byID[src.ID] = src
		}
	}
	results := s.CMS.Search(ctx, sources, j.Title, 1)
	for _, v := range results.Videos {
		src, ok := byID[v.SourceID]
		if !ok || v.Title != j.Title || v.ID == "" || v.Year != "" && v.Year != j.Year {
			continue
		}
		if ctx.Err() != nil {
			break
		}
		full, err := s.CMS.Detail(ctx, src, v.ID)
		if err != nil || full.ID != v.ID {
			continue
		}
		ep, ok := matchTransfer(j, full)
		if !ok {
			continue
		}
		err = s.Store.Update(func(st *State) error {
			for i := range st.Jobs {
				cur := &st.Jobs[i]
				if cur.ID == j.ID && cur.Status == "downloading" && cur.Attempts == j.Attempts {
					cur.TriedSources = append(cur.TriedSources, src.ID)
					cur.TransferSource = src.Name
					cur.Progress = 0
					return nil
				}
			}
			return errJobChanged
		})
		return ep, src, err
	}
	return Episode{}, Source{}, errNoAlternate
}

var archiveHash = regexp.MustCompile(`^[0-9a-f]{16}$`)

func archiveID(j Job) string {
	if archiveHash.MatchString(j.ArchiveIdentity) {
		return j.ArchiveIdentity
	}
	return identity(j.SourceID + ":" + j.VideoID)
}

// Preserve the original folder hash when the user selects a different site in search.
// Do not redirect to a previous media root or choose between conflicting archives.
func assignArchive(jobs []Job, j *Job) bool {
	if !canFallback(*j) {
		return true
	}
	folder := ""
	for _, old := range jobs {
		if old.MediaDir != j.MediaDir || old.Title != j.Title || old.Year != j.Year || old.Season != j.Season || !canFallback(old) {
			continue
		}
		if old.Episode.Number == j.Episode.Number && old.SourceID != j.SourceID && old.Status != "failed" && old.Status != "canceled" {
			return false
		}
		id := archiveID(old)
		if folder != "" && folder != id {
			return true
		}
		folder = id
	}
	if folder != "" && folder != archiveID(*j) {
		j.ArchiveIdentity = folder
	}
	return true
}
