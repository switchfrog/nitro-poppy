import { createApp, defineEventHandler, toWebHandler } from "h3";
import { poppy, poppyModule } from "nitro-poppy";

const organization = { name: "Bookshop", domain: "books.example" };
export const mod = poppyModule({ organization });
export const middleware = poppy({ organization });
const app = createApp().use(defineEventHandler(middleware));
const response = await toWebHandler(app)(
  new Request("https://books.example/.well-known/poppy.json", {
    headers: { host: organization.domain },
  }),
);
if (response.status !== 200 || (await response.json()).organization.name !== organization.name)
  throw new Error("Expected discovery from the installed package");
