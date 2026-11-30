#!/bin/bash
# Seed the two latency scenarios into a running app server on :8091.
# One Court (solo): 9 players, mixed, pools of 3, top 2 through, court A.
# Two Courts (duo): 12 players, mixed, pools of 3, top 2 through, courts B and C.
set -euo pipefail
B=http://localhost:8091/api
H=(-H 'Content-Type: application/json' -H 'X-Tournament-Password: testpassword')
mk() { curl -sf "${H[@]}" -X POST "$B/competitions" -d "$1" -o /dev/null; }
pl() { python3 -I -c "import json,sys; n=int(sys.argv[1]); p=sys.argv[2]; print(json.dumps({'players':[{'name':f'{p} Player {i+1}','dojo':f'Dojo {i%4}'} for i in range(n)]}))" "$1" "$2"; }
mk '{"id":"solo","name":"One Court","kind":"individual","format":"mixed","poolSize":3,"poolWinners":2,"roundRobin":true,"courts":["A"],"startTime":"09:00","date":"30-11-2026","numberPrefix":"S"}'
mk '{"id":"duo","name":"Two Courts","kind":"individual","format":"mixed","poolSize":3,"poolWinners":2,"roundRobin":true,"courts":["B","C"],"startTime":"09:00","date":"30-11-2026","numberPrefix":"D"}'
curl -sf "${H[@]}" -X POST "$B/competitions/solo/participants" -d "$(pl 9 Solo)" -o /dev/null
curl -sf "${H[@]}" -X POST "$B/competitions/duo/participants" -d "$(pl 12 Duo)" -o /dev/null
for c in solo duo; do
  for s in generate-draw publish-draw start; do
    curl -sf "${H[@]}" -X POST "$B/competitions/$c/$s" -d '{}' -o /dev/null
  done
done
echo seeded
