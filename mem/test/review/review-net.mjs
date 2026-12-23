// SPDX-License-Identifier: 0BSD
import { NetStack } from "unkernel-sdk/core/net.ts";
import { HostLink } from "../../src/netlink.ts";

const events = new BroadcastChannel("delivery");
let link;
let response;
events.onmessage = ({data}) => {
  if (data === "send") response.onMessage(new TextEncoder().encode("receipt\n"));
};
const post = MessagePort.prototype.postMessage;
MessagePort.prototype.postMessage = function(message, ...rest) {
  post.call(this, message, ...rest);
  if (message.t === "want") events.postMessage("waiting");
};
onmessage = ({data:m}) => {
  if (m.t === "open") {
    const backend = {
      async lookup() { return []; },
      connect() { throw new Error("the test uses UDP"); },
      udp(_addr, ev) {
        return {
          send(bytes) {
            const msg = new TextDecoder().decode(bytes);
            if (msg === "hello") ev.onMessage(new TextEncoder().encode("ack"));
            if (msg === "armed") {
              response = ev;
              events.postMessage("ready");
            }
          },
          close() {},
        };
      }
    };
    link = new HostLink(new NetStack({backend, mac:m.mac}));
  } else link.connect(m.port);
};
