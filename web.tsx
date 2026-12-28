import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, MenuBookIcon } from "@earendil-works/pi-roam/v1/web";
import { messages } from "./messages.ts";
import { CatalogApp } from "./own.ts";
import { CatalogPage } from "./web/catalog-page.tsx";

export default defineFacet((_host, self) => {
	appView(self, { id: CatalogApp, title: messages.message("app"), icon: MenuBookIcon, component: CatalogPage });
	self.contribute(Translations, messages.translations);
});
