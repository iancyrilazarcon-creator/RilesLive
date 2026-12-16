# RilesLive

Real-time train tracking for Metro Manila's LRT-2 (Recto to Antipolo), powered by commuters. Built for the Teens in AI Global Challenge 2027.

## Why I Built This
Over 100,000 students and workers ride LRT-2 every day, yet there are no public arrival boards or live train trackers. Commuters standing outside a station have no way to tell if a train is 2 minutes away or delayed by 25 minutes, making it hard to decide whether to line up for the train or take a jeepney or UV Express along Aurora Boulevard and Marcos Highway.

Instead of waiting for official GPS hardware on the trains, RilesLive uses commuter phones to track trains in real time.

## How It Works
* **ST-DBSCAN Spatial-Temporal Clustering:** Groups anonymous rider GPS pings inside a 40m lateral viaduct geofence and 500m along-track window based on speed and direction. Parallel street traffic running underneath the tracks is flagged as noise (`-1`) and ignored.
* **Adaptive ETA & Confidence Predictor:** Uses Exponential Moving Average (EMA) cruising speeds combined with Manila rush-hour station dwell times to estimate arrival times and generate an AI Confidence score.
* **Katipunan Underground Handling:** Katipunan is LRT-2's only underground station. When GPS signal drops inside the tunnel, the map switches to dead-reckoning along a dashed path toward Anonas or Santolan until pings resume.
* **Station Persistence & Driver Anchors:** Trains stay pinned on the map at 0 km/h station stops as long as at least one confirmed rider remains onboard. Verified LRT-2 train drivers can also act as single-person anchors.

## Privacy
* **No Accounts or Trip History:** No logins, user profiles, or stored movement logs.
* **Immediate Memory Purge:** Location pings live strictly in volatile memory. As soon as a rider steps off the train or exits the 40m track corridor, their tag is removed and their location data is deleted.

## Tech Stack
* **Framework:** Next.js, React, TypeScript, Tailwind CSS
* **Map & Geospatial:** Leaflet, React-Leaflet, CartoDB Voyager Tiles
* **Clustering & Prediction:** Custom TypeScript ST-DBSCAN engine + online EMA ETA predictor

## Running Locally
Clone this repository, install dependencies, and start the development server:

```bash
npm install
npm run dev
