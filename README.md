# Packet Patrol

Play as the network engineer for Brightloop Software. Read staff reports, trace network paths, and fix simulated office outages from Cisco IOS-style, Windows, and Linux terminals.

[Play the browser demo](https://packetpatrol.vercel.app/play/index.html) · [Get the desktop game](https://packetpatrol.vercel.app/#download) · [Browse the source](https://github.com/hitonnie/PacketPatrol/tree/packet-patrol-source)

![Top-down view of the Brightloop office and network equipment](https://packetpatrol.vercel.app/assets/office-floor.webp)

## Platforms

| Platform | Play or download | Progress |
| --- | --- | --- |
| Browser | [Free demo](https://packetpatrol.vercel.app/play/index.html) with 10 scenarios | Resets when you refresh |
| Windows x64 | [v1.0.14 installer](https://github.com/hitonnie/PacketPatrol/releases/tag/v1.0.14) | Local autosave |
| macOS 13+ | [v1.0.15 DMGs](https://github.com/hitonnie/PacketPatrol/releases/tag/v1.0.15) for Apple silicon and Intel | Local autosave |
| Linux x64 | [v1.0.15 downloads](https://github.com/hitonnie/PacketPatrol/releases/tag/v1.0.15) as AppImage or `.deb` | Local autosave |

The full desktop game includes 45 scenarios and supports offline play. Desktop downloads require access to the private GitHub repository. Each release includes a SHA-256 checksum.

## What you do on shift

- Diagnose faults involving VLAN trunks, DHCP, DNS, routing, Wi-Fi, and firewalls.
- Run commands on simulated workstations, switches, and routers. Capture packet paths and verify recovery before closing a ticket.
- Use Practice Lab to replay specific incidents outside your career save.
- Handle staff reports, track service recovery, and spend your budget on network upgrades.

## Screenshots

| Network topology | Switch CLI |
| --- | --- |
| ![Topology showing the ISP, firewall, core and access switches](https://packetpatrol.vercel.app/assets/topology.webp) | ![Switch terminal showing VLAN configuration and verification output](https://packetpatrol.vercel.app/assets/switch-vlan.webp) |

## Controls and saves

Use a mouse and keyboard. In the desktop edition, select the door icon to save and return to the main menu. Select Continue to resume. Open Settings → Save to find your save folder.

## Build from source

Run these commands from the `packet-patrol-source` branch.

```sh
npm ci
npm run dev
npm test
npm run build
```

| Task | Command |
| --- | --- |
| Run the desktop app | `npm run desktop` |
| Build the standalone browser demo | `npm run build:browser` |
| Package Windows x64 | `npm run dist:win` |
| Package macOS | `npm run dist:mac -- --arm64` or `npm run dist:mac -- --x64` |
| Package Linux x64 | `npm run dist:linux` |

Run macOS and Linux packaging on their respective platforms. Use `npm run icons` to regenerate the game icons.

### Signed Windows and macOS packages

Run `npm run dist:signed` on the target OS. The command builds into `release/signed/` and checks signatures before reporting success. Use a new version for a signed release.

- Windows. Configure a publicly trusted code-signing certificate. Set `PACKET_PATROL_WINDOWS_SIGNER` to the certificate subject name for a supported Windows certificate-store provider, or use the electron-builder `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` settings. The check requires valid, timestamped signatures on the app executable and installer.
- macOS. Set up a Developer ID Application certificate in your keychain, or use `CSC_LINK` and `CSC_KEY_PASSWORD`. Set `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`, or the Apple ID notarization variables supported by electron-builder. Both Mac builds must pass signature, notarization ticket, and Gatekeeper checks.

Store signing credentials in your local keychain or environment. The [installer checks](https://github.com/hitonnie/PacketPatrol/actions/runs/48738175305) cover the published Windows installer, both Mac DMGs, and the x64 Linux packages on Ubuntu 22.04 and 24.04.

The simulator and device CLIs live in `src/net/`. See `src/incidents/` for scenarios, `src/world/` for the office and staff, and `electron/` for the desktop shell.

Created by Hanyani Tonny Makhubele.
