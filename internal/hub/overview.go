package hub

import "time"

type recentItem struct {
	SourceID string    `json:"sourceId"`
	ID       string    `json:"id"`
	LineID   string    `json:"lineId"`
	Season   int       `json:"season"`
	Title    string    `json:"title"`
	Episode  string    `json:"episode,omitempty"`
	At       time.Time `json:"at,omitzero"`
}

type recentOverview struct {
	Downloads []recentItem `json:"downloads"`
	Follows   []recentItem `json:"follows"`
	Updates   []recentItem `json:"updates"`
}

// 只保留每栏最新三条，避免复制、排序整个任务库。时间相同时后入队的优先。
func addRecent(items []recentItem, item recentItem) []recentItem {
	const limit = 3
	i := len(items)
	for i > 0 && !item.At.Before(items[i-1].At) {
		i--
	}
	if i == limit {
		return items
	}
	if len(items) < limit {
		items = append(items, recentItem{})
	}
	copy(items[i+1:], items[i:])
	items[i] = item
	return items
}

func (s *Service) overview() any {
	out := recentOverview{Downloads: []recentItem{}, Follows: []recentItem{}, Updates: []recentItem{}}
	s.Store.mu.RLock()
	defer s.Store.mu.RUnlock()
	for i := range s.Store.state.Jobs {
		j := &s.Store.state.Jobs[i]
		if j.Status == "completed" {
			out.Downloads = addRecent(out.Downloads, recentItem{SourceID: j.SourceID, ID: j.VideoID, LineID: j.LineID, Season: j.Season, Title: j.Title, Episode: j.Episode.Name, At: j.CompletedAt})
		}
	}
	for _, f := range s.Store.state.Follows {
		item := recentItem{SourceID: f.Video.SourceID, ID: f.Video.ID, LineID: f.LineID, Season: f.Season, Title: f.Video.Title, At: f.CreatedAt}
		line, _ := findLine(f.Video, f.LineID)
		latest := 0
		for _, ep := range line.Episodes {
			if ep.Number >= latest {
				latest, item.Episode = ep.Number, ep.Name
			}
		}
		out.Follows = addRecent(out.Follows, item)
		if !f.LastUpdate.IsZero() {
			item.At = f.LastUpdate
			out.Updates = addRecent(out.Updates, item)
		}
	}
	return out
}
