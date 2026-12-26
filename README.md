# Dev Ports

An Omarchy shell bar widget for inspecting local listening TCP ports, opening web dev servers in your browser, copying addresses, and safely stopping stuck processes.

![Dev Ports preview](preview.png)

## Features

- **Live bar indicator**: Shows the active dev/API/DB service count right on your bar.
- **Smart port classification** *(zero network probing)*:
  - **`WEB`** — HTTP dev servers (`node`, `vite`, `next-server`, `bun`, `deno`, `uvicorn`, `rails`, `hugo`, etc.)
  - **`API`** — Local LLM/inference servers (`llama-server`, `ollama`, `vllm`, etc.)
  - **`DB`** — Databases & brokers (`postgres`, `redis`, `mysql`, `mongod`, etc.)
  - **`RPC`** — Internal editor/agent/IPC sockets (hidden in **Dev** mode, visible in **All** mode)
  - **`SYS`** — System daemons such as DNS (`:53`) and CUPS (`:631`)
- **No surprise 404s**: The **Open in browser** button is shown only for `WEB` servers.
- **Smart copy**: Copies `http://localhost:<port>` for `WEB`/`API` servers and `localhost:<port>` for `DB`/`RPC`/`SYS` sockets.
- **Safe stop**: Two-step `Stop?` confirmation verifies the target process via Linux `pidfd_open`, `/proc/<pid>/stat` `starttime` and `comm`, and an active `ss` listener check on the exact port before sending `SIGTERM` with `pidfd_send_signal` — preventing PID-reuse mistakes.
- **Live search**: Filter by port number, process name, host, PID, or badge label (`web`, `api`, `db`, `rpc`, `sys`).
- **Zero idle overhead**: Refreshes every 3 seconds *only while the popup is open*; right-click the bar button to refresh manually.
- **Security-first**: No network requests, no shell interpolation (uses `Process` argument arrays and `subprocess` with `shell=False`), `Text.PlainText` for all plugin display text, markup-escaped tooltips, and bounded output parsing.
- **Theme & i18n ready**: Uses Omarchy `Style` and `Commons.Color` tokens and ships flat JSON translations under `i18n/`.

## Dependencies

Standard Linux / Wayland desktop utilities:

- `python3` (3.9+ standard library, with Linux `pidfd_open` / `pidfd_send_signal`) — scans `/proc/<pid>/stat` & `VmRSS` and delivers race-free `SIGTERM`
- `ss` (`iproute2`) — lists and re-verifies listening TCP sockets
- `wl-copy` (`wl-clipboard`) — copies URLs/addresses to the clipboard
- `xdg-open` (`xdg-utils`) — opens `WEB` server URLs in your default browser

## Installation

```bash
omarchy plugin add https://github.com/segfault1010/omarchy-dev-ports --enable
omarchy bar put dharmendra.dev-ports --section right
```

## Usage

- **Left-click** the bar icon to open/close the **Dev Ports** popup.
- **Right-click** the bar icon to refresh the port list immediately.
- Toggle **Dev / All** in the popup header to include or hide internal `RPC` and `SYS` ports.
- Click **Open** (for `WEB` rows), **Copy**, or **Stop** (click twice within 4 seconds to confirm).

## Removal

```bash
omarchy bar remove dharmendra.dev-ports
omarchy plugin disable dharmendra.dev-ports
omarchy plugin remove dharmendra.dev-ports
```

## Tests

```bash
node test/test_model.js
python3 -m unittest test/test_port_ctl.py
omarchy plugin validate .
```

## License

MIT — see [LICENSE](LICENSE).
