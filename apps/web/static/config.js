// Runtime configuration. The container entrypoint replaces the placeholders with the
// deployment's URLs (apps/web/entrypoint.sh). It is a file, not an inline script, so the
// Content-Security-Policy can allow it without a hash that would change on every deploy.
window.__CONFIG__ = { apiUrl: "__API_URL__", wsUrl: "__WS_URL__", feedbackUrl: "__FEEDBACK_URL__" };
