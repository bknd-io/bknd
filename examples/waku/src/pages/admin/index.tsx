import { requestRedirect } from "waku/router/server";

export default async function AdminIndex() {
   await new Promise((resolve) => setTimeout(resolve, 100));
   requestRedirect("/admin/data");
   return null;
}

export const getConfig = async () => {
   return {
      render: "dynamic",
   } as const;
};
