# Region packs

`hr-dl-rj.json.gz` currently holds **Delhi + Haryana** (built 2026-12-13: 24,008 roads, 3,344 hazard nodes). Rajasthan is
deferred: the public Overpass servers were overloaded or broken that day. To add it, build the state on its own and merge:

```sh
python3 tools/build_region_pack.py --regions IN-RJ --out /tmp/pack-rj.json.gz
python3 tools/build_region_pack.py --merge web/packs/hr-dl-rj.json.gz /tmp/pack-rj.json.gz --name "Delhi + Haryana + Rajasthan" --out web/packs/hr-dl-rj.json.gz
```

Builder notes: one request per state and road class, replies cached in `/tmp/overpass-cache`, mirrors rotated;
`OVERPASS_ENDPOINTS=url1,url2` overrides the server list. Full build from scratch:

```sh
python3 tools/build_toll_pack.py plazas.csv --out /tmp/tolls.json      # optional, NHAI car fees
python3 tools/build_region_pack.py --regions IN-HR IN-DL IN-RJ --tolls /tmp/tolls.json --out web/packs/hr-dl-rj.json.gz
```

The app downloads the pack once (Settings → Drive data → Refresh pack) and keeps it in IndexedDB. Map tiles are not
part of the pack: OpenFreeMap's terms allow caching tiles you have viewed, not bulk downloads.
