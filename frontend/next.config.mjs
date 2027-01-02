/** @type {import('next').NextConfig} */
const isGitHubPages = process.env.GITHUB_PAGES === "true";

// GitHub's configure-pages action supplies the right path for the current
// Pages hostname: "/ExamShield" for the project URL, or "" for a custom
// domain. Keep the old project-site path as a fallback for local workflows
// that only set GITHUB_PAGES=true.
const githubPagesBasePath = isGitHubPages
  ? process.env.GITHUB_PAGES_BASE_PATH ?? "/ExamShield"
  : "";

const nextConfig = {
  output: "export",
  trailingSlash: true,
  ...(githubPagesBasePath
    ? {
        basePath: githubPagesBasePath,
        assetPrefix: `${githubPagesBasePath}/`,
      }
    : {}),
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
