# Engine logos

Each engine's own logo, used only to identify that engine. `manifest.json` records the source, the credited author, the
licence and the SHA-256 of each file; the build refuses a file whose hash differs.

- **Stockfish, Leela Chess Zero:** copied unchanged from each project's website. Neither project states a licence for its
  logo.
- **Triumviratus:** `docs/images/logo_mark_dark.svg` from the project's repository, unchanged. The repository is GPL-3.0
  and gives the logo no separate licence.
- **pawnocchio:** `assets/main_pawnocchio-A.png` from the project's repository, licensed CC BY-ND 4.0 by the project
  (`assets/LICENSE` there). Scaled from 2150x2150 to 256x256 so the page does not load 1.4 MB for a small tile; nothing
  else changed. CC BY-ND allows copying, also commercially, with credit and without adaptations; it treats changes needed
  only for a format or medium as not being adaptations, and a plain rescale is taken to be one. If that reading is not
  accepted, use the original file unchanged (update its hash in `manifest.json`). Credit: "pawnocchio logo by the
  pawnocchio project, CC BY-ND 4.0".

A logo can be a trademark, and its artwork is copyrighted separately from the code. Get written permission from each
project before using these in a commercial product, or delete the file: the site then shows a plain lettered tile for
that engine.
