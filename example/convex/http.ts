import { httpRouter } from "convex/server";
import { internal } from "./_generated/api.js";
import { postyard } from "./mail.js";

const http = httpRouter();
postyard.registerRoutes(http, { onEvent: internal.mail.onEvent });

export default http;
