import path from 'node:path';
import type { Configuration } from 'webpack';

const config: Configuration = {
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        exclude: /node_modules/,
        use: { loader: 'ts-loader', options: { transpileOnly: true } },
      },
    ],
  },
  resolve: { extensions: ['.js', '.ts', '.tsx'] },
  entry: { main: path.resolve(__dirname, 'src/main/index.ts') },
  output: { path: path.resolve(__dirname, '.webpack/main'), filename: 'index.js' },
  target: 'electron-main',
  node: { __dirname: false, __filename: false },
};

export default config;
