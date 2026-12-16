import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

/**
 * Content-Security-Policy: only the directives that need no per-request state.
 *
 * `script-src` is deliberately NOT set. vinext can apply a nonce to its inline scripts, but it
 * reads that nonce from a per-request CSP header produced in middleware; a static header here
 * cannot carry one, and without a nonce `script-src` would have to allow 'unsafe-inline', which
 * adds no protection. Revisit by generating the nonce in `middleware.ts` and verifying the RSC
 * flight scripts and HMR still run before enabling it.
 */
const CSP = [
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
].join("; ");

const nextConfig: NextConfig = {
  // Receipts are up to 10 MB and CSV imports up to 1 MB; both arrive through server actions.
  experimental: { serverActions: { bodySizeLimit: "11mb" } },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Live internal dashboard: nothing is ever cached by a CDN or the browser.
          { key: "Cache-Control", value: "private, no-store" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Content-Security-Policy", value: CSP },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // HSTS over plain-http localhost would only confuse browsers, so production only.
          ...(isProduction
            ? [
                {
                  key: "Strict-Transport-Security",
                  value: "max-age=31536000; includeSubDomains",
                },
              ]
            : []),
        ],
      },
    ];
  },
};

export default nextConfig;
