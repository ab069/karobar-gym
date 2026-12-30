import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/noto-nastaliq-urdu/arabic-400.css";
import "@fontsource/noto-nastaliq-urdu/arabic-700.css";
import "karobar-core/ui/styles.css";
import "./gym.css";
import {
  ActivityScreen, App, DrawerScreen, ItemsScreen, SalesScreen, SellScreen, SettingsScreen, StaffScreen, type Page,
} from "karobar-core/ui";
import { createRoot } from "react-dom/client";
import { CheckInScreen } from "./checkin.tsx";
import { ClassesScreen } from "./classes.tsx";
import { MembersScreen } from "./members.tsx";
import { PlansScreen } from "./plans.tsx";
import { ReportsPage } from "./reports.tsx";
import { labels, urdu } from "./urdu.ts";

const pages: Page[] = [
  { id: "checkin", label: "Check-in", needs: "visits.write", screen: CheckInScreen },
  { id: "members", label: "Members", needs: "members.read", screen: MembersScreen },
  { id: "classes", label: "Classes", needs: "classes.use", screen: ClassesScreen },
  { id: "shop", label: "Shop", needs: "sales.create", screen: SellScreen },
  { id: "sales", label: "Sales", needs: "sales.read", screen: SalesScreen },
  { id: "items", label: "Items", needs: "items.write", screen: ItemsScreen },
  { id: "plans", label: "Plans", needs: "plans.write", screen: PlansScreen },
  { id: "drawer", label: "Drawer", needs: "shift.use", screen: DrawerScreen },
  { id: "reports", label: "Reports", needs: "reports.read", screen: ReportsPage },
  { id: "activity", label: "Activity", needs: "audit.read", screen: ActivityScreen },
  { id: "staff", label: "Staff", needs: "staff.write", screen: StaffScreen },
  { id: "settings", label: "Settings", needs: "settings.write", screen: SettingsScreen },
];

createRoot(document.getElementById("root")!).render(<App product="Karobar Gym" pages={pages} phrases={urdu} labels={labels} />);
