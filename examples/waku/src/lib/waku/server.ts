import { getRequest, requestRefresh } from "waku/router/server";
import { getApi } from "../../bknd";

export function context() {
   return { req: getRequest() };
}

export function handlerReq() {
   return getRequest();
}

export function headers() {
   const req = getRequest();
   return new Headers(req.headers);
}

export function rerender() {
   requestRefresh();
}

export async function getUserApi(opts?: { verify?: boolean }) {
   return await getApi({
      headers: headers(),
      verify: !!opts?.verify,
   });
}
