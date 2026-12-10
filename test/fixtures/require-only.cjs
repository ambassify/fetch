// Child-process fixture; mocha's recursive spec glob also loads it.
if (require.main !== module)
    return;

require('../..');
