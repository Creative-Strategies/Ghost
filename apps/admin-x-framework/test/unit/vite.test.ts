// @vitest-environment node
import {resolve} from 'node:path';
import adminXViteConfig from '../../src/vite';
import {build} from 'vite';

it('bundles default and named React imports as admin globals on Node 26', async () => {
    const entry = resolve('virtual-admin-entry.js');
    const config = adminXViteConfig({packageName: 'test-admin', entry});
    const output = await build({
        ...config,
        configFile: false,
        build: {...config.build, write: false, minify: false},
        plugins: [...(config.plugins || []), {
            name: 'test-admin-entry',
            resolveId: id => (id === entry ? id : null),
            load: id => (id === entry ? 'export {default, useState} from "react"; export {createPortal} from "react-dom";' : null)
        }]
    });

    const [bundle] = Array.isArray(output) ? output : [output];
    if (!('output' in bundle)) {
        throw new Error('Expected a one-off Vite build');
    }
    const code = bundle.output[0].code;
    expect(code).toContain('React.useState');
    expect(code).toContain('ReactDOM.createPortal');
    expect(code).not.toContain('React.module.exports');
});
