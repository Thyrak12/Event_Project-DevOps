const standalone = process.env.NEXT_STANDALONE === "1";
const configuredGateway = process.env.EVENTOPS_GATEWAY_URL;
const gateway = configuredGateway || "http://127.0.0.1:8080";

export default {
  output: standalone ? "standalone" : undefined,
  poweredByHeader: false,
  async rewrites() {
    return standalone && !configuredGateway
      ? []
      : [{ source: "/api/:path*", destination: new URL("/api/:path*", gateway).href }];
  },
};
