const path = require('node:path');

/**
 * The desktop host no longer builds a VPP frontend. Next.js is the renderer
 * build authority; this config exists only to compile the preload bridge that
 * exposes native capabilities to the canonical application.
 */
module.exports = {
  module: {
    rules: [
      {
        test: /\.ts$/,
        exclude: /node_modules/,
        use: {
          loader: 'ts-loader',
          options: {
            transpileOnly: true,
            configFile: path.resolve(__dirname, 'tsconfig.webpack.json'),
          },
        },
      },
    ],
  },
  resolve: { extensions: ['.js', '.ts'] },
  output: { path: path.resolve(__dirname, '.webpack/renderer'), filename: '[name].js' },
  target: 'electron-preload',
};
