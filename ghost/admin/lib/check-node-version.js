'use strict';

const semver = require('semver');
const {engines} = require('../package.json');

module.exports = function checkNodeVersion() {
    if (!semver.satisfies(process.version, engines.node)) {
        // eslint-disable-next-line no-console
        console.error(`Ghost Admin requires Node.js ${engines.node}. Found ${process.version}. Run nvm install from the repository root.`);
        process.exit(1);
    }
};
