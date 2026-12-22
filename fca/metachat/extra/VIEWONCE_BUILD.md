# View-once native build

`viewonce-go.patch` touches `bridge-go/bridge/` in two places:

- `media.go` - adds `viewOnce` to `SendE2EEImageOptions` /
  `SendE2EEVideoOptions` and wraps the content in
  `ConsumerApplication.ViewOnceMessage` when it is true (the SEND path).
- `events.go` - adds the missing `ConsumerApplication_Content_ViewOnceMessage`
  case to `extractE2EEMessage` and a `viewOnce` field on `Attachment`, so an
  incoming view-once photo/video is unwrapped to a real attachment instead of
  being dropped (the RECEIVE path that `!once -s` depends on).
- `events.go` (reply) - `extractE2EEReplyTo` now decodes the quoted message
  payload instead of returning only `messageId`/`senderId`/`text`, and `ReplyTo`
  carries the quoted media metadata (`type`, `mimeType`, `fileName`, `fileSize`,
  `width`, `height`, `duration`, `directPath`, `mediaKey`, `mediaSha256`,
  `mediaEncSha256`, `viewOnce`). This is what `e2ee/e2ee.js` already read to
  rebuild `messageReply.attachments` when its in-memory cache is empty - without
  it that fallback was dead code, so replying `!once -s` to a view-once photo
  after a restart reported "kono photo/video paoa jayni". A quoted view-once
  photo/video is nested the same way as a received one, so the same unwrapping
  applies.

The binaries currently in `build/` were built from **`c0399a2` (tag v1.1.3)** —
the same revision the previously shipped binaries came from — so the dependency
set (and the exported `Mx*` symbol list) is identical to the stock library; only
the view-once behaviour is added. Upstream `main` (df5ec17) does **not** contain
the fix yet.

Build (Go >= 1.24, cgo, C compiler; verified with Go 1.25.7 + gcc 14.2.0):

    git clone --recurse-submodules https://github.com/yumi-team/meta-messenger.js
    cd meta-messenger.js
    git checkout c0399a2            # keep binary parity with the shipped build
    git submodule update --init --recursive
    git apply /path/to/viewonce-go.patch
    cd bridge-go && go mod tidy     # no-op at this revision; go.sum stays pinned
    go build -buildmode=c-shared -ldflags="-s -w" -o ../build/messagix.so .

Windows (cross-compile):

    sudo apt-get install -y mingw-w64
    CGO_ENABLED=1 GOOS=windows GOARCH=amd64 CC=x86_64-w64-mingw32-gcc \
      go build -buildmode=c-shared -ldflags="-s -w" -o ../build/messagix.dll .

(`npm run build:go` does the Linux build with exactly these flags but always
targets the host OS, so the DLL above has to be produced by hand.)

Sanity check (no live session needed): `go test ./bridge/ -run 'ViewOnce|ReplyTo'` and
`strings build/messagix.so | grep -c ViewOnceMessage`.

Copy the resulting `messagix.so` / `messagix.dll` over
`includes/metachat/extra/build/`, then set `onceViewNativeSend: true` under the
`e2ee` object in the root `config.json` (read into
`ctx.globalOptions.onceViewNativeSend` by `includes/metachat/index.js`).

Until the new binary is in place leave it OFF — an old binary ignores `viewOnce`
and would send a normal photo, and it also cannot see *incoming* view-once
media. `OnceView.send` fails closed in that case rather than falling back to a
permanent send.
