# WebGRBL

Browser-based GRBL sender for laser engravers (built around the Creality Falcon 5), using the Web Serial API.

Goals: multi-object canvas (images, DXF, GCode), homing/jogging/framing, raster engrave + outline cut as **one job**, DXF import.

## Develop

```sh
npm test            # unit tests (node:test, no dependencies)
npm run build       # src/ -> dist/
npm run serve       # http://localhost:8080 (localhost is a secure context, so Web Serial works)
```

Tests include a fake GRBL controller (`test/fake-grbl.js`) so the streamer is verified without hardware.

## Deploy (Docker)

```sh
docker compose up -d --build   # tests run inside the image build; a failing test fails the build
```

Serves on `127.0.0.1:8087`. Point a Cloudflare Tunnel public hostname at `http://localhost:8087`; Cloudflare provides the HTTPS that Web Serial requires. Protect it with Cloudflare Access.

## Layout

- `src/` app source (ES modules, no framework)
- `src/grbl/streamer.js` character-counting GCode streamer
- `test/` tests and the fake GRBL
- `scripts/` build and dev server
- `.github/workflows/ci.yml` runs tests, build and the Docker build on push
