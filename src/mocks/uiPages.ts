// show_ui pages for the staging build (mock numbers): a trip plan, an analysis with charts, and a question as a form.
// Each is checked against the operator's validator in test/uiPages.test.js, so a page the model could not send is not mocked either.
export const TRIP_PAGE = [
  'root = Stack([head, note, tabs, budget, go])',
  'head = CardHeader("Taipei, 3 days", "27 Dec - 29 Dec · 2 people · from Incheon")',
  'note = Callout("info", "Estimates", "Prices are estimates in KRW. Check the flights and the hotel before booking.")',
  'tabs = Tabs([t1, t2, t3])',
  't1 = TabItem("d1", "Day 1 · Arrive", [s1])',
  's1 = Steps([StepsItem("09:40 Land at Taoyuan (TPE)", "Airport MRT to Taipei Main Station, about 40 min, NT$150."), StepsItem("13:00 Lunch at Din Tai Fung (Xinyi)", "Book a table or expect a 40 min wait. About ₩45,000 for two."), StepsItem("15:30 Check in, Zhongshan", "Hotel Cozzi: ₩132,000 a night."), StepsItem("19:00 Raohe Night Market", "Walk 20 min from the hotel. Cash only at most stalls.")])',
  't2 = TabItem("d2", "Day 2 · Jiufen", [s2])',
  's2 = Steps([StepsItem("08:30 Bus 1062 from Zhongxiao Fuxing", "About 80 min to Jiufen. Go early: the old street fills after 11:00."), StepsItem("11:30 Jiufen Old Street and tea house", "Amei Tea House for the view, ₩20,000 for two."), StepsItem("15:00 Shifen sky lanterns", "Train from Ruifang, 30 min. ₩18,000 a lantern."), StepsItem("19:30 Back for dinner near the hotel", "Mala hotpot at Ma La 99, ₩60,000 for two.")])',
  't3 = TabItem("d3", "Day 3 · Leave", [s3])',
  's3 = Steps([StepsItem("09:00 Breakfast at Fu Hang Soy Milk", "Closes at 12:30. ₩9,000 for two."), StepsItem("11:00 Souvenirs: Dihua Street", "Pineapple cakes at Chia Te, about ₩30,000."), StepsItem("14:30 MRT to the airport", "Check-in closes 2 hours before the 17:55 flight.")])',
  'budget = Table([Col("Item", ["Flights (2)", "Hotel (2 nights)", "Food", "Transport and tickets", "Spare"]), Col("Estimate (KRW)", ["₩640,000", "₩264,000", "₩190,000", "₩85,000", "₩120,000"])])',
  'go = Buttons([Button("Add the 3 days to my calendar", @ToAssistant("Add these three days to my calendar", {trip: "taipei-2026-12"}), "primary"), Button("Din Tai Fung on the map", @OpenUrl("https://maps.app.goo.gl/dintaifung"), "secondary"), Button("Change the budget", @ToAssistant("Redo the plan with a lower budget"), "tertiary")])',
].join('\n')

export const ANALYSIS_PAGE = [
  'root = Stack([head, kpis, split, trend, bigTable, follow])',
  'head = CardHeader("Spending, November", "Finance database (mock) · transfers excluded")',
  'kpis = Stack([k1, k2, k3], "row", "m", "stretch", "start", true)',
  'k1 = Card([TextContent("Spent", "small"), TextContent("₩1,547,500", "large-heavy"), Tag("+8% vs October", null, "sm", "warning")])',
  'k2 = Card([TextContent("Largest category", "small"), TextContent("식비 40%", "large-heavy"), Tag("₩612,400", null, "sm", "neutral")])',
  'k3 = Card([TextContent("Daily average", "small"), TextContent("₩53,400", "large-heavy"), Tag("-3% vs October", null, "sm", "success")])',
  'split = Card([CardHeader("By category"), HorizontalBarChart(["식비", "쇼핑", "교통", "문화·여가", "구독·통신", "의료·건강"], [Series("November", [612400, 455900, 184000, 132500, 98700, 64000])])])',
  'trend = Card([CardHeader("Per week"), BarChart(["W1", "W2", "W3", "W4", "W5"], [Series("Spending", [402000, 356000, 298000, 331500, 160000])])])',
  'bigTable = Card([CardHeader("Largest purchases"), Table([Col("Date", ["11-03", "11-12", "11-18", "11-21"]), Col("Where", ["Coupang", "Hanwha Hotel", "Shinsegae", "SK Telecom"]), Col("Amount", ["₩189,000", "₩164,000", "₩142,900", "₩98,700"])])])',
  'follow = Buttons([Button("Why did shopping rise?", @ToAssistant("Why did shopping rise in November?")), Button("Compare with the last 6 months", @ToAssistant("Compare my monthly spending for the last 6 months"), "secondary")])',
].join('\n')

export const CHOICE_PAGE = [
  'root = Card([head, form])',
  'head = CardHeader("Godiva, Catch Table", "Choose what to try at the 09:00 opening")',
  'form = Form("pick", btns, [f1, f2, f3])',
  'f1 = FormControl("Day", Select("day", [SelectItem("sat", "Saturday 26 Dec"), SelectItem("sun", "Sunday 27 Dec")], "Choose a day"))',
  'f2 = FormControl("People", Chips("party", "single", [ChipItem("2", "2"), ChipItem("3", "3"), ChipItem("4", "4")], null, "2"))',
  'f3 = FormControl("Slots, latest first", CheckBoxGroup("slots", [CheckBoxItem("19:00", "Dinner", "s1900", true), CheckBoxItem("17:30", "Early dinner", "s1730", true), CheckBoxItem("15:00", "Tea time", "s1500")]), "Nothing is paid. A deposit stops the run.")',
  'btns = Buttons([Button("Prepare the reservation", @ToAssistant("Prepare a reservation with these choices"), "primary")])',
].join('\n')

export const UI_MOCKS = { trip: { title: 'Taipei trip plan', code: TRIP_PAGE }, analysis: { title: 'Spending in November', code: ANALYSIS_PAGE }, choice: { title: 'Reservation choices', code: CHOICE_PAGE } }
