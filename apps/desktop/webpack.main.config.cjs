const path = require('node:path');

module.exports = {
  module: {
    rules: [
      {
        test: /\.tsx?$/,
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
  resolve: { extensions: ['.js', '.ts', '.tsx'] },
  entry: { main: path.resolve(__dirname, 'src/main/index.ts') },
  output: { path: path.resolve(__dirname, '.webpack/main'), filename: 'index.js' },
  target: 'electron-main',
  node: { __dirname: false, __filename: false },
};
