[Lee esta página en español](README.md)

# File transfer between browsers

A web page to pass a file from one computer to another with a link.

**[Open the page](https://svn11x.github.io/transfer_p2p/)**

![The page with the panel to pick a file, create the sending link and see the status.](docs/images/capture-page.en.svg)

## The idea in one minute

You want to pass a video from your computer to another person. It is too big for email and you do not want to leave it stored in a service.

With the page you do it like this:

1. **📂 Pick.** Select the file.
2. **🔗 Share.** Press **Generar enlace de envío** and send the link.
3. **📥 Receive.** The other person opens the link.
4. **⏳ Wait.** Both pages must stay open until it ends.

## Words you will find

| Word | What it means |
| --- | --- |
| Direct connection | The two browsers send the data to each other. |
| WebRTC | The browser feature that allows that connection. |
| PeerJS | A library that makes WebRTC easier to use. |
| Relay | A middle point that forwards the data at once. |
| Worker | A small program that runs on Cloudflare, a cloud service. |

## Quick start

To use it, just [open the page](https://svn11x.github.io/transfer_p2p/). You install nothing and need no account. The page is in Spanish.

To publish your own Worker you need [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org/), which runs the tools, and a Cloudflare account. In a terminal, the window where you give orders with text:

```bash
git clone https://github.com/SVN11X/transfer_p2p
cd transfer_p2p/worker
npm install
npx wrangler login
npm run deploy
```

At the end the address of your Worker appears. Copy it into `config.js`. The [deployment guide](GUIA_DESPLIEGUE.md) explains each step and how to publish the page.

## One step further: what happens inside

![First a direct connection with PeerJS is tried, then one with native WebRTC and last a Cloudflare relay.](docs/images/how-it-works.en.svg)

The page tries three ways in order: a direct connection with PeerJS, a direct connection with WebRTC and, if both fail, a relay on Cloudflare. The Worker coordinates the session and the link lasts 4 hours. Cloudflare does not store the file, but it does store its name and size while it coordinates.

Anyone who has the link can receive the file. Through the relay the data is not encrypted from end to end, so the middle point could read it. Do not send anything confidential.

## Go deeper

The guide is in Spanish.

| If you want to | Read |
| --- | --- |
| Publish your copy and solve failures | [Deployment guide](GUIA_DESPLIEGUE.md) |
| See the timeouts and retries | [config.js](config.js) |
| Read the Worker code | [worker/src/index.js](worker/src/index.js) |

## Contributing

You can open an issue, which is a report or a question on GitHub, or propose a change.

## License

No license was chosen yet. Until then, the rights stay with the author.
