const standalone = process.env.NEXT_STANDALONE === "1";
const gateway = process.env.EVENTOPS_GATEWAY_URL ?? "http://127.0.0.1:8080";

export default {
  output: standalone ? "standalone" : undefined,
  poweredByHeader: false,
  async rewrites() {
    return standalone ? [] : [{ source: "/api/:path*", destination: new URL("/api/:path*", gateway).href }];
  },
};
