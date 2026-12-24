# fetch
Loads the prefered Fetch API for the environment.

Based on the [unfetch](https://github.com/developit/unfetch) polyfill.

## Installation
```sh
npm install --save @ambassify/fetch
```
## Usage
```js
const fetch = require('@ambassify/fetch');
```
## Environments
### Browser
The browser will load either the native implementation on `window.fetch` or [unfetch](https://github.com/developit/unfetch).

### NodeJS
NodeJS will attempt to retrieve `global.fetch`,
if that is missing it will check if we are actually using node by checking the existence of global `process`.

If `process` is not defined [unfetch](https://github.com/developit/unfetch) will be loaded, otherwise [node-fetch](https://www.npmjs.com/package/node-fetch) will be loaded.

#### Compat mode
`AMBASSIFY_FETCH_MODE` makes the package always use [node-fetch](https://www.npmjs.com/package/node-fetch), even when `global.fetch` exists. It accepts two values:

- `compat`: plain node-fetch, without warnings and without instrumentation overhead.
  Use it as the drop-in replacement for the `--no-experimental-fetch` `NODE_OPTIONS` workaround, which Node 24 and later refuse to start with.
- `compat-warn`: node-fetch that also emits the `AFETCH_*` deprecation warnings described below.
  Use it to build the migration worklist from logs or test runs. It adds per-call overhead, most noticeably while streaming a response body.

```sh
AMBASSIFY_FETCH_MODE=compat node app.js
AMBASSIFY_FETCH_MODE=compat-warn node app.js
```

- The variable is read once, when the module loads. Changing it afterwards has no effect.
- Only the exact values `compat` and `compat-warn` are accepted: case-sensitive, without surrounding spaces. Unset or empty means the default mode.
- Any other value emits a `Warning` with code `AFETCH_MODE_UNKNOWN`, naming both accepted values `"compat"` and `"compat-warn"`, and falls back to the default mode.
  It is not a deprecation, so `--no-deprecation` does not hide it and `--throw-deprecation` does not crash on it.

##### Deprecation warnings (`compat-warn`)
With `AMBASSIFY_FETCH_MODE=compat-warn`, every use of a node-fetch feature that builtin fetch lacks emits a `DeprecationWarning`
with an `AFETCH_*` code and the file and line of the calling code. `AMBASSIFY_FETCH_MODE=compat` emits none of them.
Each code warns once per call site, so the warnings form the worklist for moving to builtin fetch.

- Silence them with `node --no-deprecation`.
- Turn them into failures (e.g. in tests) with `node --throw-deprecation`. The warning is thrown as an uncaught exception, so the process exits non-zero.
- Show a stack trace for each with `node --trace-deprecation`.

| Code | Trigger | Builtin fetch replacement |
|------|---------|---------------------------|
| `AFETCH_TIMEOUT` | `timeout` request option | `signal: AbortSignal.timeout(ms)` |
| `AFETCH_AGENT` | `agent` request option | an undici `dispatcher` |
| `AFETCH_SIZE` | `size` request option | check `content-length` or count bytes while reading `res.body` |
| `AFETCH_COMPRESS` | `compress` request option | none, builtin fetch always decompresses |
| `AFETCH_FOLLOW` | `follow` request option | `redirect: 'manual'`, builtin fetch follows up to 20 redirects |
| `AFETCH_HWM` | `highWaterMark` request option | none |
| `AFETCH_INSECURE_PARSER` | `insecureHTTPParser` request option | `node --insecure-http-parser` |
| `AFETCH_FORM_DATA` | a [form-data](https://www.npmjs.com/package/form-data) package instance as `body` | the global `FormData` |
| `AFETCH_METHOD_CASE` | a `method` that is not upper-case, other than `delete`, `get`, `head`, `options`, `post`, `put` (e.g. `patch`) | write the method upper-case |
| `AFETCH_NODE_STREAM` | a Node-stream-only method on `res.body`: `pipe`, `on`, `read`, `destroy`, `toArray`, `map`, ... | `for await` over `res.body`, `stream.Readable.fromWeb(res.body)`, or `res.json()` / `res.text()` / `res.arrayBuffer()` |
| `AFETCH_BUFFER` | `res.buffer()` | `Buffer.from(await res.arrayBuffer())` |
| `AFETCH_TEXT_CONVERTED` | `res.textConverted()` | decode `res.arrayBuffer()` with `TextDecoder` |
| `AFETCH_HEADERS_RAW` | `res.headers.raw()` | `res.headers.get()`, `res.headers.getSetCookie()` or iterating `res.headers` |
| `AFETCH_RES_SIZE` | reading `res.size` | none |
| `AFETCH_RES_TIMEOUT` | reading `res.timeout` | none |
| `AFETCH_ERR_TYPE` | reading `err.type` on a rejected request | `err.name` (`TypeError`, `TimeoutError`, `AbortError`) and `err.cause` |
| `AFETCH_ERR_ERRNO` | reading `err.errno` on a rejected request | `err.cause.code` |

In `compat-warn`, clones made with `res.clone()` warn like the original response.
Portable usage does not warn in `compat-warn`: `res.json()`, `res.text()`, `res.arrayBuffer()`, `res.blob()`, `for await` over `res.body`,
`stream.pipeline(res.body, ...)` and `res.headers.get()`.

Known limitations of `compat-warn`, which it does not warn about or warns about wrongly:

- Body chunks are a `Buffer` in node-fetch and a `Uint8Array` with builtin fetch.
- `err.code` is not flagged, because logger error serializers read it. Builtin fetch has no `err.code`; use `err.cause.code`.
- Code checking `err instanceof FetchError` or `err.name == 'FetchError'` is not flagged.
- Redirect and compression behaviour differs between node-fetch and builtin fetch and is not flagged.
- When a wrapper library (e.g. `@ambassify/fetch-api`, `@ambassify/fetch-retried`) uses a node-fetch feature, the warning points at the wrapper library's own line, not at the application.
- Code that already branches on `res.body instanceof ReadableStream` still warns when it takes the node-fetch branch.
- `util.inspect` (and `console.log`) shows `err.type`, `err.errno`, `res.size` and `res.timeout` as getters instead of their values.
- `JSON.stringify`, `Object.assign`, object spread or `for...in` over an error or a response (e.g. logger serializers) reads `err.type`, `err.errno`, `res.size` and `res.timeout`, and warns at the calling line.
- `err.type` and `err.errno` only warn on errors from a rejected request. Errors raised while reading the body (e.g. `invalid-json` from `res.json()`, `max-size` via `size`, `body-timeout`) do not warn.

## Contribute
We really appreciate any contribution you would like to make, so don't
hesitate to report issues or submit pull requests.

## License
This project is released under a MIT license.

## About us
If you would like to know more about us, be sure to have a look at [our website](https://www.ambassify.com), or our Twitter accounts [Ambassify](https://twitter.com/Ambassify), [Sitebase](https://twitter.com/Sitebase), [JorgenEvens](https://twitter.com/JorgenEvens).
