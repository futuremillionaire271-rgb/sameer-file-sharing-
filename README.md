# qrdrop

Send files between two devices on the same Wi-Fi by scanning a QR code.

One device runs `qrdrop`, which starts a small web server and prints a QR code in
the terminal. The other device scans it with its normal camera app and the
browser opens straight onto the file. Nothing is uploaded anywhere — the bytes go
directly over your local network.

- **No dependencies.** Only Node.js 16+. The QR encoder, the ZIP writer and the
  web server are all in this repository; `npm install` has nothing to install.
- **No account, no cloud, no internet.** It works on a Wi-Fi network with no
  internet connection at all.
- **Works with any phone.** The scanning device just needs a camera and a
  browser — nothing to install on that side.

## Quick start

**Send a file from your computer to your phone:**

```console
$ qrdrop send holiday.jpg
```

A QR code appears. Point your phone's camera at it, tap the notification, tap
**Save**. Press `Ctrl+C` when you are done.

**Send a file from your phone to your computer:**

```console
$ qrdrop receive
```

Scan the code, tap **Tap to choose files**, pick what you want. The files land in
the folder you ran the command from. Choose a different folder with
`qrdrop receive ~/Downloads`.

You can pass several files, or a whole folder:

```console
$ qrdrop send report.pdf notes.txt photos/
```

With more than one file the page also offers **Download all**, which streams a
ZIP built on the fly.

## Install

No install is strictly required — run it straight from the repository:

```console
$ node bin/qrdrop.js send myfile.pdf
```

To get a `qrdrop` command on your PATH:

```console
$ npm link          # from inside this repository
$ qrdrop send myfile.pdf
```

## Usage

```
qrdrop send <file|folder>...   Share files; the other device scans and downloads
qrdrop receive [folder]        Show an upload page; the other device sends to you
qrdrop <file|folder>...        Shorthand for "send"
```

| Option | What it does |
| --- | --- |
| `-p, --port <n>` | Port to listen on (default 4000; moves to the next free port if taken) |
| `-H, --host <ip>` | Advertise this address instead of the detected one |
| `--two-way` | In send mode, also accept files coming back (saved to the current folder) |
| `--once` | Stop after the first completed transfer |
| `--timeout <m>` | Stop automatically after *m* minutes |
| `--big` | Draw a chunkier QR code, for terminals with small fonts |
| `--url-only` | Print just the URL, no QR code |

## How it works

1. `qrdrop` finds your machine's address on the local network, preferring real
   Wi-Fi/Ethernet interfaces over virtual ones (Docker, VPNs, and similar).
2. It starts an HTTP server on that address with a random token in the path, so
   the URL is not guessable by someone else on the same network.
3. It renders that URL as a QR code directly in your terminal, using half-block
   characters so the code stays small enough to scan off a laptop screen.
4. The scanning device opens a small mobile-friendly page and downloads or
   uploads over plain HTTP. Downloads support range requests, so a transfer that
   drops out can resume instead of starting over.

Large files stream in both directions and are never buffered in memory, so
sending a 10 GB video costs about as much RAM as sending a text file.

Uploads are written to a temporary `.part` file and renamed only once the
transfer completes, so an interrupted upload never leaves a file that looks
finished. Names that collide get ` (2)`, ` (3)` and so on rather than
overwriting anything.

## Good to know

- **Both devices must be on the same network.** Phone on mobile data instead of
  Wi-Fi is the most common reason it will not connect.
- **Traffic is plain HTTP**, unencrypted, and anybody on that network who has the
  link can use it for as long as the command runs. That is fine on your home
  Wi-Fi; on café or airport Wi-Fi, treat it as public. Press `Ctrl+C` when you
  are finished — the link dies with the process.
- **Guest networks often block device-to-device traffic** ("AP isolation" or
  "client isolation"). If the page never loads, this is usually why; a normal
  home network, or a phone hotspot that both devices join, will work.
- **Your firewall may prompt** the first time you run it. It needs to accept
  incoming connections on the chosen port.
- If the address it picked is wrong, the banner prints the other addresses it
  found. Use `--host` to force one.

## Development

```console
$ npm test
```

The suite covers the QR encoder, ZIP output, filename sanitising, range
requests, and both server modes end to end.

The QR encoder was verified against the `zxing-cpp` decoder — the same engine
behind most phone scanners — across every version and error-correction level it
supports, and its output was compared module-for-module with a reference
implementation. `test/golden-qr.json` holds fixtures from that run so a
regression in the encoder fails the suite immediately.

## Limits

- The QR encoder covers versions 1–10 in byte mode, which is far more than a LAN
  URL needs (about 200 characters at the default error-correction level).
- ZIP archives are stored, not compressed. The payload is usually photos and
  video that will not compress anyway, and storing lets the download start
  instantly. Entries above 4 GB switch to zip64 automatically.

## License

MIT
