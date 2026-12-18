package helper

import "math"

// poolSeat is one competitor's place: which pool, and where in its list.
type poolSeat struct {
	pool, member int
}

// sharingRing finds unseeded competitors, one from each of several pools, who
// can all move on to the next one's pool so that fewer pairs of dojo-mates
// share a pool. Two competitors trading places is the shortest ring; a longer
// one is needed when every such trade only moves the pair somewhere else.
//
// It answers nil when there is no ring, and then no other way to fill the
// pools has fewer pairs sharing: the seeds stay where they are and each pool
// keeps its size. That holds because each further member of a dojo in a pool
// adds more pairs than the one before, so a fill that can be bettered at all
// can be bettered along a single ring (a minimum-cost flow with convex costs
// is optimal when it has no negative cycle).
//
// A move takes a member of dojo d from pool i to pool j and changes the pairs
// by counts[j][d] - (counts[i][d] - 1). The search is Bellman-Ford over the
// pools, each step costing its cheapest move.
func sharingRing(pools []Pool, counts, poolDojoIDs [][]int) []poolSeat {
	cost := make([][]int, len(pools))
	mover := make([][]int, len(pools))
	for i := range pools {
		cost[i] = make([]int, len(pools))
		mover[i] = make([]int, len(pools))
		for j := range pools {
			cost[i][j] = math.MaxInt
			for k, player := range pools[i].Players {
				if player.Seed > 0 || i == j {
					continue
				}
				id := poolDojoIDs[i][k]
				if c := counts[j][id] - (counts[i][id] - 1); c < cost[i][j] {
					cost[i][j], mover[i][j] = c, k
				}
			}
		}
	}

	total := make([]int, len(pools))
	from := make([]int, len(pools))
	last := -1
	for range pools {
		last = -1
		for i := range pools {
			for j := range pools {
				if cost[i][j] != math.MaxInt && total[i]+cost[i][j] < total[j] {
					total[j], from[j], last = total[i]+cost[i][j], i, j
				}
			}
		}
		if last < 0 {
			return nil
		}
	}

	// Still improving after a round per pool, so the way back from the last
	// pool improved runs into the ring. Walk far enough to be on it.
	for range pools {
		last = from[last]
	}
	var ring []poolSeat
	for j := last; ; j = from[j] {
		ring = append([]poolSeat{{from[j], mover[from[j]][j]}}, ring...)
		if from[j] == last {
			return ring
		}
	}
}
