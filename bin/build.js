process.env.PDMAAS_NODE_ENV = 'production';
var webpack = require('webpack');
var config = require('../config/webpack.pro.config.js');

// Only the generated web assets belong to this build.
require('fs').rmSync(require('path').resolve(__dirname, '../app/build'), {recursive: true, force: true});

webpack(config).run((err, stats) => {
    if (err) {
        console.log('Failed to compile.', [err]);
        process.exit(1);
    }

    if (stats.compilation.errors.length) {
        console.log('Failed to compile.', stats.compilation.errors);
        process.exit(1);
    }

    console.log('build success');
});
