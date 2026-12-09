# Integration (phase 1.1)

Run `python -m velocity report` for the generated capability matrix. Summary of what was found while researching (community/package sources, not vendor docs):

* **TMInterface** (TMNF/TMUF TAS tool): the pip `tminterface` client only works with TMInterface < 2.0.0; 2.0+ uses AngelScript plugins. `integration/tmi_bridge.py` defines a JSON-lines protocol and the Python side (tested against a mock plugin). **You must supply the AngelScript plugin; none is included.** Results are TAS-class.
* **TM2020 via Openplanet**: TMRL/TrackmaniaRL read telemetry through an Openplanet plugin over local TCP and expose Gymnasium environments (Windows host; Linux/Proton experimental). `integration/openplanet_adapter.py` is an **unverified skeleton**: you must map the plugin's wire format in `parse`, and controls need `vgamepad` on Windows.
* **Determinism / tick**: community sources describe a 100 Hz tick and deterministic replays; TM2020 determinism under changed inputs is disputed in community threads - verify with your backend before relying on it.
* **Browser canvas / synthetic input**: not assumed to work, not implemented. Use a local companion process.
* **Replay/ghost data**: replays carry inputs; extracting them is backend-specific and not implemented.

Next real step: pick ONE backend, implement `parse`, run `physics.calibration.run_protocols` through it, and look at `Calibration.poorly_identified`.
