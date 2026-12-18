/** @type {import('next').NextConfig} */
const nextConfig = {
  webpack(config, { buildId, webpack }) {
    // O cliente e a rota estática precisam identificar a mesma compilação.
    config.plugins.push(new webpack.DefinePlugin({
      "process.env.MOBILE_BUILD_ID": JSON.stringify(buildId)
    }));
    return config;
  }
};

export default nextConfig;
