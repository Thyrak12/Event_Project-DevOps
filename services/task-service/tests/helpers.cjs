const { once } = require("node:events");

async function listen(t, app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

function request(url, path, method = "GET", body) {
  return fetch(url + path, {
    method, headers: { "Content-Type": "application/json", "X-Request-ID": "task-flow" },
    body: JSON.stringify(body),
  });
}

module.exports = { listen, request };
