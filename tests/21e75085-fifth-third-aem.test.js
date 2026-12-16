const express = require('express');
const http = require('http');

process.env.NODE_ENV = 'test';

const verticalRoutes = require('../app/routes/verticals');

let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(verticalRoutes);
  server = http.createServer(app);
  server.listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll((done) => { server.close(done); });

test('GET /fifth-third-aem serves the static Fifth Third homepage with the disclaimer', async () => {
  const { status, body } = await new Promise((resolve, reject) => {
    http.get(`${baseUrl}/fifth-third-aem`, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: text }));
    }).on('error', reject);
  });
  expect(status).toBe(200);
  expect(body).toContain('<title>Personal Banking | Fifth Third Bank</title>');
  expect(body).toContain('NOT ACTUALLY A FIFTH THIRD SITE — internal demo only, not affiliated with, endorsed by, or a real product of Fifth Third Bank, National Association.');
  expect(body).not.toMatch(/<form|fetch\(|<video/i);
});
