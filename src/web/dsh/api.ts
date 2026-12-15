import type { MessageDto } from "@shared/protocol";

// One wire codec and one transient/committed reducer for both entry points.
type Json = Record<string, unknown>;
export const dshClient = {
  request(method: string, params: object, id: string) {
    return {jsonrpc:"2.0",method,id,params};
  },
  parse(packet: Json) {
    if (packet.jsonrpc !== "2.0") throw Error("unsupported_api");
    if (typeof packet.method === "string" && packet.params) {
      const { data, ...address } = packet.params as Json;
      return {...address,type:packet.method,body:data};
    }
    if (typeof packet.id !== "string") throw Error("invalid_reply");
    if (packet.error) return {type:"error",id:packet.id,body:(packet.error as Json).data ?? {code:"invalid_request"}};
    const result = packet.result as Json;
    if (!result || typeof result !== "object") throw Error("invalid_reply");
    if (result.status === "recorded" && result.reply) {
      const receipt = result.reply as Json;
      if (receipt.jsonrpc !== "2.0" || !receipt.id || receipt.method) throw Error("invalid_receipt");
      result.reply = {id:receipt.id,type:receipt.error?"error":"ack",body:receipt.error?(receipt.error as Json).data:receipt.result};
    }
    return {type:"ack",id:packet.id,body:result};
  },
  patch(items: MessageDto[], change: {item?:MessageDto; live?:MessageDto|null}) {
    const next = items.filter(i => i.id !== "live" && i.id !== change.item?.id);
    if (change.item) next.push(change.item);
    if (change.live) next.push(change.live);
    return next;
  }
};
