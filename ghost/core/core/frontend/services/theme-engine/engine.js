const hbs = require('express-hbs');
const config = require('../../../shared/config');
const instance = hbs.create();

// @TODO think about a config option for this e.g. theme.devmode?
if (config.get('env') !== 'production') {
    instance.handlebars.logger.level = 0;
}

instance.escapeExpression = instance.handlebars.Utils.escapeExpression;

instance.configure = function configure(partialsPath, themePath) {
    const hbsOptions = {
        partialsDir: [config.get('paths').helperTemplates],
        onCompile: function onCompile(exhbs, source) {
            return exhbs.handlebars.compile(source, {preventIndent: true});
        },
        restrictLayoutsTo: themePath,
        maxAsyncDepth: 0
    };

    if (partialsPath) {
        hbsOptions.partialsDir.push(partialsPath);
    }

    const renderFile = instance.express4(hbsOptions);
    // Templates only need the view path, not the services stored in Express settings.
    return function render(filename, options, callback) {
        const settings = {views: options.settings?.views};
        return renderFile(filename, {...options, settings}, callback);
    };
};

module.exports = instance;
