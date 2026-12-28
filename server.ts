import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { Catalog } from "./own.ts";
import { CatalogKeeper, serveKeeper } from "./server/keeper.ts";

export default defineFacet((host) => {
	serveKeeper(host);
	host.serve(
		Catalog,
		(_params, _principal, _admitted, self) => {
			const keeper = self.get(CatalogKeeper, {});
			return {
				settings: keeper.settings,
				paused: keeper.paused,
				running: keeper.running,
				last: keeper.last,
				next: keeper.next,
				tools: keeper.tools,
				runNow: (ctx) => keeper.runNow(ctx),
				publishNow: (ctx) => keeper.publishNow(ctx),
				setPaused: (args, ctx) => keeper.setPaused(args, ctx),
				change: (args, ctx) => keeper.change(args, ctx),
				lookAtTools: (ctx) => keeper.lookAtTools(ctx),
			};
		},
		{ admit: admitOwner },
	);
});
