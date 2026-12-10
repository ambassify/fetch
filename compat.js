const path = require('path');
const nodeFetch = require('node-fetch');

const OWN_FILES = [ __filename, path.join(__dirname, 'index.js') ];
const NODE_FETCH_DIR = path.dirname(require.resolve('node-fetch')) + path.sep;

const REQUEST_OPTIONS = {
    timeout: [ 'AFETCH_TIMEOUT', 'use signal: AbortSignal.timeout(ms)' ],
    agent: [ 'AFETCH_AGENT', 'use an undici dispatcher' ],
    size: [ 'AFETCH_SIZE', 'check content-length or count bytes while reading res.body' ],
    compress: [ 'AFETCH_COMPRESS', 'builtin fetch always decompresses' ],
    follow: [ 'AFETCH_FOLLOW', 'builtin fetch follows up to 20 redirects; use redirect: \'manual\' to limit' ],
    highWaterMark: [ 'AFETCH_HWM', 'builtin fetch has no replacement' ],
    insecureHTTPParser: [ 'AFETCH_INSECURE_PARSER', 'use node --insecure-http-parser' ],
};

const UPPER_CASED_METHODS = [ 'DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT' ];

const NODE_STREAM_METHODS = [
    'pipe', 'unpipe', 'on', 'once', 'addListener', 'off', 'removeListener', 'read', 'setEncoding',
    'pause', 'resume', 'isPaused', 'destroy', 'wrap',
    'toArray', 'map', 'filter', 'forEach', 'reduce', 'some', 'every', 'find', 'flatMap', 'take', 'drop',
    'iterator', 'compose',
    'prependListener', 'prependOnceListener', 'removeAllListeners', 'listeners', 'listenerCount',
    'rawListeners', 'eventNames', 'setMaxListeners', 'getMaxListeners',
];

const warned = new Set();

function hasOwn(target, name) {
    return Object.prototype.hasOwnProperty.call(target, name);
}

function getCallSites() {
    const { prepareStackTrace, stackTraceLimit } = Error;
    const holder = {};

    try {
        Error.prepareStackTrace = (_err, callSites) => callSites;
        Error.stackTraceLimit = 10;
        Error.captureStackTrace(holder, getCallSites);
        // V8 ignores the override when nested in another prepareStackTrace or with frozen intrinsics.
        return Array.isArray(holder.stack) ? holder.stack : [];
    } finally {
        Error.prepareStackTrace = prepareStackTrace;
        Error.stackTraceLimit = stackTraceLimit;
    }
}

// The first frame outside this package is the caller. Node internals, builtins (`<anonymous>`)
// and node-fetch call these members on the consumer's behalf, so their calls are not reported.
function findCaller() {
    const caller = getCallSites().find(site => !OWN_FILES.includes(site.getFileName()));
    const file = caller && caller.getFileName();

    if (!file || file.startsWith('node:') || file.startsWith(NODE_FETCH_DIR))
        return null;

    return { file, line: caller.getLineNumber(), column: caller.getColumnNumber() };
}

function warn(code, message) {
    const caller = findCaller();
    if (!caller)
        return;

    const { file, line, column } = caller;
    const key = `${code}@${file}:${line}`;
    if (warned.has(key))
        return;

    warned.add(key);
    process.emitWarning(`${message} (at ${file}:${line}:${column})`, { type: 'DeprecationWarning', code });
}

function wrapMethod(target, name, wrap) {
    const original = target[name];
    if (typeof original != 'function')
        return;

    Object.defineProperty(target, name, {
        configurable: true,
        writable: true,
        enumerable: false,
        value: wrap(original),
    });
}

function warnOnCall(target, name, code, message) {
    wrapMethod(target, name, original => function(...args) {
        warn(code, message);
        return original.apply(this, args);
    });
}

function warnOnRead(target, name, code, message) {
    if (!hasOwn(target, name))
        return;

    let value = target[name];
    Object.defineProperty(target, name, {
        configurable: true,
        enumerable: true,
        get() {
            warn(code, message);
            return value;
        },
        set(newValue) {
            value = newValue;
        },
    });
}

function instrumentBody(body) {
    if (!body)
        return;

    for (const method of NODE_STREAM_METHODS) {
        warnOnCall(body, method, 'AFETCH_NODE_STREAM',
            `res.body.${method}() is Node-stream-only; builtin fetch returns a web ReadableStream, `
            + 'use for await, stream.Readable.fromWeb(res.body) or the body mixin methods');
    }
}

function instrumentResponse(res) {
    instrumentBody(res.body);

    warnOnCall(res, 'buffer', 'AFETCH_BUFFER',
        'res.buffer() does not exist on builtin fetch; use Buffer.from(await res.arrayBuffer())');
    warnOnCall(res, 'textConverted', 'AFETCH_TEXT_CONVERTED',
        'res.textConverted() does not exist on builtin fetch; decode res.arrayBuffer() with TextDecoder');
    warnOnCall(res.headers, 'raw', 'AFETCH_HEADERS_RAW',
        'res.headers.raw() does not exist on builtin fetch; use headers.get(), headers.getSetCookie() or iterate');
    warnOnRead(res, 'size', 'AFETCH_RES_SIZE', 'res.size does not exist on builtin fetch');
    warnOnRead(res, 'timeout', 'AFETCH_RES_TIMEOUT', 'res.timeout does not exist on builtin fetch');

    // node-fetch gives the original response a new body when it is cloned.
    wrapMethod(res, 'clone', original => function(...args) {
        const clone = original.apply(this, args);
        instrumentBody(this.body);
        return instrumentResponse(clone);
    });

    return res;
}

function instrumentError(err) {
    if (!err || typeof err != 'object')
        return err;

    warnOnRead(err, 'type', 'AFETCH_ERR_TYPE',
        'err.type is node-fetch specific; builtin fetch rejects with a TypeError (cause in err.cause), '
        + 'or a DOMException named TimeoutError or AbortError');
    warnOnRead(err, 'errno', 'AFETCH_ERR_ERRNO',
        'err.errno is node-fetch specific; builtin fetch exposes the system error as err.cause');

    return err;
}

function checkRequest(options) {
    const { body, method } = options;

    for (const option of Object.keys(options)) {
        if (!hasOwn(REQUEST_OPTIONS, option))
            continue;

        const [ code, replacement ] = REQUEST_OPTIONS[option];
        warn(code, `fetch option "${option}" is ignored by builtin fetch; ${replacement}`);
    }

    if (body && typeof body.getBoundary == 'function') {
        warn('AFETCH_FORM_DATA',
            'form-data package bodies are sent as "[object FormData]" by builtin fetch; use the global FormData');
    }

    const upperCased = typeof method == 'string' && method.toUpperCase();
    if (upperCased && upperCased != method && !UPPER_CASED_METHODS.includes(upperCased)) {
        warn('AFETCH_METHOD_CASE',
            `method ${JSON.stringify(method)} is sent as-is by builtin fetch, which only upper-cases `
            + `${UPPER_CASED_METHODS.join(', ')}; write it upper-case`);
    }
}

module.exports = async function fetch(url, options = {}) {
    checkRequest(options);

    try {
        return instrumentResponse(await nodeFetch(url, options));
    } catch (err) {
        throw instrumentError(err);
    }
};
