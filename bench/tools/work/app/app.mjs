// SPDX-License-Identifier: 0BSD
// Start a web server with express, ask it one time, and stop.
import express from "express";

const app = express();
app.get("/hello/:n", (req, res) => res.send(`hello ${req.params.n * 2}`));
const server = app.listen(0, "127.0.0.1", async () => {
	console.log(await (await fetch(`http://127.0.0.1:${server.address().port}/hello/21`)).text());
	server.close();
	server.closeAllConnections();
});
