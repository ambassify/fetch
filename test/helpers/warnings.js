const nextTick = () => new Promise(resolve => setImmediate(resolve));

// emitWarning delivers on a later tick, so drain two turns before reading.
function recordWarnings() {
    const seen = [];
    const listener = warning => {
        if (String(warning.code).startsWith('AFETCH_'))
            seen.push(warning);
    };

    process.on('warning', listener);

    return {
        async take() {
            await nextTick();
            await nextTick();
            return seen.splice(0);
        },
        stop() {
            process.removeListener('warning', listener);
        }
    };
}

// Returns "<file>:<line>:" of the line that calls here().
function here() {
    const frame = new Error().stack.split('\n')[2];
    return frame.match(/\(?([^()\s]+:\d+):\d+\)?$/)[1] + ':';
}

module.exports = { recordWarnings, here };
