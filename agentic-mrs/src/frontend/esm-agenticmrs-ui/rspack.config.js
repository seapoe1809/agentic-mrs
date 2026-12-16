/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 * Derived from openmrs-esm-template-app (MPL 2.0), Copyright (C) OpenMRS Inc.
 */
const zlib = require('zlib');
const config = require('openmrs/default-rspack-config');

// Self-hosted Smoother fonts (src/styles/smoother/fonts, SIL OFL 1.1) are emitted as files, never inlined.
config.assetRuleConfig.test = /\.(png|jpe?g|gif|woff2)$/i;

/**
 * TASK-0041 #17: emit .br (quality 11) and .gz (level 9) next to every JS/CSS/JSON file of a production build.
 * The O3 frontend image's nginx serves `$uri.br` / `$uri.gz` first (try_files), the same way it serves the upstream
 * apps; without them the gateway gzips on the fly at a low level. Brotli makes our chunks ~30 % smaller than that
 * (e.g. the root chunk 156 KB -> 107 KB), which is ~0.5 s less on a 3G phone's first visit. Emitted inside the build,
 * so the default CleanWebpackPlugin never leaves a stale sibling next to a rebuilt chunk.
 */
class PrecompressPlugin {
  apply(compiler) {
    const { RawSource } = compiler.webpack.sources;
    compiler.hooks.thisCompilation.tap('AgenticmrsPrecompress', (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: 'AgenticmrsPrecompress', stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_REPORT },
        () => {
          if (compiler.options.mode !== 'production') return;
          for (const { name, source } of compilation.getAssets()) {
            if (!/\.(js|css|json)$/.test(name)) continue;
            const buf = Buffer.from(source.buffer());
            if (buf.length < 1024) continue;
            const br = zlib.brotliCompressSync(buf, {
              params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length },
            });
            compilation.emitAsset(name + '.br', new RawSource(br));
            compilation.emitAsset(name + '.gz', new RawSource(zlib.gzipSync(buf, { level: 9 })));
          }
        },
      );
    });
  }
}

/**
 * TASK-0056 (optional TASK-0055 handoff a): `agenticmrs-preload.txt` next to the bundle, the chunk files the chart
 * summary needs on a cold start, one per line, in load order: the `root` page's chunks, then the summary route's.
 * Derived from the build's own chunk graph (the import() origins), never by hand. A startup script may turn it into
 * <link rel="preload"> hints (worth it on HTTP/1.1 only). Written when the build is done, so the clean step keeps it.
 */
const PRELOAD_GROUPS = [
  { from: /(^|\/)src\/index\.ts$/, request: './root.component' },
  { from: /(^|\/)src\/root\.component\.tsx$/, request: './patient-summary/patient-summary.component' },
];
class PreloadListPlugin {
  apply(compiler) {
    compiler.hooks.done.tap('AgenticmrsPreloadList', (stats) => {
      if (compiler.options.mode !== 'production' || stats.hasErrors()) return;
      const { chunks = [] } = stats.toJson({ all: false, chunks: true, chunkOrigins: true, ids: true });
      const files = [];
      for (const group of PRELOAD_GROUPS) {
        for (const c of chunks) {
          const inGroup = (c.origins ?? []).some(
            (o) => o.request === group.request && group.from.test(String(o.moduleName ?? '').split(' + ')[0]),
          );
          if (!inGroup) continue;
          for (const f of c.files ?? []) {
            if (/\.(js|css)$/.test(f) && !files.includes(f)) files.push(f);
          }
        }
      }
      if (files.length) {
        require('fs').writeFileSync(require('path').join(compiler.outputPath, 'agenticmrs-preload.txt'), files.join('\n') + '\n');
      }
    });
  }
}

/**
 * TASK-0056: chunking for phones. With the assistant out of the shell chunk (app-shell.component.tsx), code shared by
 * the chart screens is split by the default rule into many small chunks (the summary needed 16 files after the shell:
 * on HTTP/1.1 that is 3 waves of 6 requests on a 2 s RTT line). A shared chunk is made only from 50 kB of source up
 * (default 20 kB); smaller shared modules stay in each screen's own chunk. Measured on the TASK-0056 build: summary
 * 14 files / 204 kB br (was 12 / 239 kB with the assistant in the shell); all chunks together +67 kB br (duplicates,
 * fetched only by the idle chart prefetch). The few Carbon icons used anywhere share one chunk instead of one per
 * icon bucket (a 0.5 kB request on the chart path).
 */
function tuneSplitChunks(built) {
  const sc = (built.optimization.splitChunks = built.optimization.splitChunks || {});
  sc.minSize = 50000;
  sc.cacheGroups = {
    ...(sc.cacheGroups || {}),
    carbonIcons: {
      test: /[\\/]node_modules[\\/]@carbon[\\/](icons-react|react[\\/]icons)[\\/]/,
      name: 'carbon-icons',
      chunks: 'all',
      priority: 20,
      enforce: true,
    },
  };
}

module.exports = (env, argv) => {
  const built = config(env, argv);
  tuneSplitChunks(built);
  built.plugins = [...(built.plugins ?? []), new PrecompressPlugin(), new PreloadListPlugin()];
  return built;
};
Object.assign(module.exports, config);
