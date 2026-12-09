# Integration report (phase 1.1)

Verified = exercised against the real thing in a session. Nothing below except the surrogate simulator has been verified.

## Surrogate simulator (velocity.sim)
- verified: **True**
- telemetry: pos, vel, heading, yaw_rate, airborne, surface, gates, finish
- controls: steer, gas, brake
- deterministic: True; repeatable reset: True
- replay/ghost access: False; checkpoint events: True
- notes: NOT Trackmania physics. For pipeline development and regression tests only; findings are environment='sim'.

## TM2020 via Openplanet plugin + virtual gamepad (UNVERIFIED)
- verified: **False**
- telemetry: whatever the chosen plugin streams (typically pos, vel, orientation, gear, rpm, checkpoint/finish)
- controls: virtual gamepad axes/buttons (vgamepad) - not exact digital-key timing
- deterministic: None; repeatable reset: False
- replay/ghost access: False; checkpoint events: True
- notes: Real-time (wall-clock) stepping: cannot be run faster than the game and is subject to scheduling jitter. Use tmrl/TrackmaniaRL's rtgym-style pacing for training. Must run on the Windows host.

## TMInterface 2.x AngelScript bridge (UNVERIFIED)
- verified: **False**
- telemetry: pos, vel, heading, airborne, gates, finish (as exposed by plugin)
- controls: steer/gas/brake as plugin input events
- deterministic: True; repeatable reset: True
- replay/ghost access: True; checkpoint events: True
- notes: TMNF/TMUF (and whichever other titles TMInterface supports - check its docs). TAS-class tooling: results are NOT eligible for human leaderboards. Plugin must be written/supplied by the user.

## Research findings

- **TMInterface (TMNF/TMUF)**: TAS-oriented tool for Trackmania Nations/United Forever; the pip 'tminterface' Python client only works with TMInterface < 2.0.0; 2.0+ exposes an AngelScript plugin API. (https://github.com/donadigo/TMInterfaceClientPython)
- **TM2020 via Openplanet**: TMRL / TrackmaniaRL read telemetry through an Openplanet plugin over local TCP (TrackmaniaRL documents ports 9000 telemetry / 9001 session on localhost) and provide Gymnasium environments; Windows is the supported host, Linux/Proton is experimental. (https://pypi.org/project/TrackmaniaRL/; https://github.com/trackmania-rl/tmrl)
- **Determinism**: Community sources describe a fixed 100 Hz physics tick and deterministic replays built from inputs (TM2020 determinism under input changes is disputed in community threads - verify before relying on it). (https://lr.eu.psf.lt/r/TrackMania/comments/1jww598/why_dont_trackmania_race_times_measure_to_the)
- **Competitive rules**: Tool-assisted runs are tracked separately (TAS leaderboards) and the community has run large replay-integrity investigations; AI/scripted runs must not be submitted as human records. (https://tasvideos.org/Forum/Topics/22766; https://www.pcgamer.com/trackmania-dev-analyses-15-years-worth-of-records-to-root-out-the-cheaters)

## Hard limits
- No game memory modification, no anti-cheat circumvention, no submission of engine runs to human leaderboards.
- Browser canvas capture / synthetic input was NOT assumed to work and is not implemented; a local companion process is the supported route.
