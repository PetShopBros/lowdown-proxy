// 서버 용도 분류 규칙 v4 의 단어표 (2026-12-22). 쓰는 곳: scanner/purpose-lib.ts
//   설계·시험 기록: 프로젝트 문서 claude/lowdown-server-purpose-plan-2026-12-20.md
//   점수: strong 3점(하나로 충분), medium 2점, weak 1점. 두 낱말 묶음은 _ 로 잇는다(real_estate).
//   단어를 고치면 PURPOSE_RULES 버전을 올린다. 버전이 다른 결과끼리는 비교하지 않는다.

export const PURPOSE_RULES = 'purpose-v4';

export interface PurposeWords {
  strong: string;
  medium: string;
  weak: string;
}

export const PURPOSE_WORDS = {
  agent_network: {
    strong: `
      agent_commerce agent_commerces agent_communities agent_community agent_directories agent_directory agent_economies agent_economy agent_forum agent_forums agent_identities
      agent_identity agent_marketplace agent_marketplaces agent_name agent_names agent_network agent_networks agent_registries agent_registry agent_reputation agent_reputations
      agent_to_agent agent_to_agents erc_8004 erc_8004s hire_ai hire_ais machine_payable machine_payables mcp_registries mcp_registry paid_tool paid_tools pay_per_call
      pay_per_calls rank_mcp rank_mcps`,
    medium: `
      a2a erc8004 erc8004s escrow escrows moltbook moltbooks`,
    weak: `
      agent agents discover discovers earn forum forums hire jobs marketplace marketplaces micropayment micropayments notaries notary receipt receipts reputation reputations
      trust trusts x402`,
  },
  ai_agents: {
    strong: `
      agent_memories agent_memory agent_skill agent_skills agents_md agents_mds ai_memories ai_memory claude_md claude_mds llm_routing llm_routings memory_infrastructure
      memory_infrastructures multi_agent multi_agents persistent_memories persistent_memory project_memories project_memory subagents`,
    medium: `
      embedding embeddings huggingface huggingfaces llm llms multiagent multiagents ollama ollamas rag subagent`,
    weak: `
      agent agents context contexts inference inferences knowledge knowledges memories memory model models prompt prompts reasoning reasonings semantic semantics skill skills`,
  },
  commerce: {
    strong: `
      aliexpress amazon_ads cart coupons cupones cupons e_commerce e_commerces ecommerce ecommerces flower_deliveries flower_delivery lazada lazadas loyalty_program
      loyalty_programs marketplace_seller marketplace_sellers online_store online_stores product_search product_searchs promo_code promo_codes seller_central seller_centrals
      shoe_size shoe_sizes shopifies shopify shopping shoppings sneakers woocommerce woocommerces`,
    medium: `
      amazon amazons coupon cupon cupone deal deals ebay etsy merchant merchants retail retailer retailers retails shoe sneaker watch_configurator watch_configurators`,
    weak: `
      brand brands buy catalog catalogs catalogue catalogues checkout checkouts discount discounts inventories inventory order orders price prices product products shipping
      shippings shop sold store stores`,
  },
  communication: {
    strong: `
      chatwoot chatwoots cold_email cold_emails dkim dmarc dmarcs email_deliverabilities email_deliverability email_inbox email_inboxs otp phone_call phone_calls sip sms_call
      sms_calls spf voice_agent voice_agents`,
    medium: `
      deliverabilities deliverability discord discords gmail gmails inbox inboxs mailboxe mailboxes outlook outlooks sms telegram telegrams whatsapp whatsapps`,
    weak: `
      call calls chat contact contacts email emails message messages messaging messagings phone phones replies reply send thread threads`,
  },
  company_data: {
    strong: `
      business_registries business_registry cnpj companies_from companies_froms companies_house companies_houses company_check company_checks company_credit company_credits
      company_data company_datas company_intelligence company_intelligences company_registries company_registry company_search company_searchs kyb`,
    medium: `
      insolvencies insolvency`,
    weak: `
      business companies company financial financials registries registry`,
  },
  databases: {
    strong: `
      bigqueries bigquery clickhouse clickhouses data_qualities data_quality databricks duckdb duckdbs elasticsearch elasticsearchs mongo mongodb mongodbs mongos mysql mysqls
      neo4j neo4js postgres postgresql postgresqls snowflake snowflakes sqlite sqlites`,
    medium: `
      database databases databrick dataset datasets db lineage lineages postgre redi redis sql supabase supabases warehouse warehouses`,
    weak: `
      analytic analytics csv dashboard dashboards queries query schema schemas table tables`,
  },
  developer_tools: {
    strong: `
      alertmanager alertmanagers api_flow api_flows ci_failure ci_failures cicd cloud_sandboxe cloud_sandboxes code_audit code_audits code_search code_searchs crash_report
      crash_reports devtools docker dockers github githubs gitlab gitlabs gpu_server gpu_servers ios_apps jenkins k8s kubernetes load_test load_tests microvms nahook nahooks
      node_js npm_dependencies npm_dependency prometheus python_dependencies python_dependency sentries sentry ssh_port ssh_ports terraform terraforms typescript typescripts
      webhooks_from webhooks_froms xcode xcodes`,
    medium: `
      aws azure azures base64 base64s codebase codebases compiler compilers cron css debugger debuggers debugging debuggings deploy deployment deployments deploys devop devops
      devtool dns figma figmas git hosting hostings java javascript javascripts jenkin jwt kubernete lint linter linters microvm nodej nodejs npm openapi openapis prometheu
      pypi python pythons react reacts regex regexs repo repos repositories repository rust sandboxe sandboxes ssh swagger swaggers unities unity unreal unreals uptime uptimes
      uuid vercel vercels webhook webhooks`,
    weak: `
      api apps backend backends build builds cli cloud clouds code coding codings component components debug debugs developer developers docs documentation documentations
      domain domains endpoint endpoints html json logs monitoring monitorings release releases sdk test tests ui vps yaml`,
  },
  documents: {
    strong: `
      docx e_signature e_signatures esignature esignatures excel_conversion excel_conversions file_conversion file_conversions ocr pdf_accessibilities pdf_accessibility
      powerpoint powerpoints pptx xlsx`,
    medium: `
      dropbox dropboxs epub esign esigns latex latexs pdf pdfs slide slides spreadsheet spreadsheets`,
    weak: `
      conversion conversions convert converts document documents drive drives excel excels file files folder folders markdown markdowns sign signature signatures template
      templates word`,
  },
  education: {
    strong: `
      college_admission college_admissions curriculum curriculums edupage edupages homework homeworks language_learning language_learnings mentors schools students teachers
      tutor tutoring tutorings tutors worksheets`,
    medium: `
      college colleges course courses dictionaries dictionary education educations mentor school student teacher universities university worksheet`,
    weak: `
      exam grade grades learn learning learnings learns lesson lessons math quizze quizzes`,
  },
  energy_environment: {
    strong: `
      agriculture agricultures agrifood agrifoods air_qualities air_quality carbon_footprint carbon_footprints electricities electricity emissions gas_storage gas_storages
      grid_data grid_datas hazardous_waste hazardous_wastes sea_level sea_levels solar_panel solar_panels solar_power solar_powers`,
    medium: `
      carbon carbons climate climates crop crops emission energies energy farm`,
    weak: `
      hazard hazards power powers storage storages waste wastes`,
  },
  engineering_manufacturing: {
    strong: `
      3d_printing 3d_printings arduino arduinos autocad autocads bim board_repair board_repairs bom cad cnc esp32 esp32s fea gears gerber gerbers homeassistant homeassistants
      modbus packaging_design packaging_designs parametric_part parametric_parts pcb plc smarthome smarthomes solidworks zigbee zigbees`,
    medium: `
      bluetooth bluetooths engineering engineerings iot manufacturing manufacturings modbu mqtt raspberries raspberry robot robotic robotics robots ros sensor sensors solidwork`,
    weak: `
      assemblies assembly camera cameras device devices drawing drawings equipment equipments hardware hardwares part parts printer printers structural structurals`,
  },
  finance: {
    strong: `
      accounting accountings bank_account bank_accounts bonds bookkeeping bookkeepings budget_app budget_apps corporate_bond corporate_bonds crypto_wallet crypto_wallets
      cryptocurrencies cryptocurrency defi double_entries double_entry earnings_result earnings_results edgar edgars equities equity equity_research equity_researchs etf
      ev_ebitda ev_ebitdas expense_tracker expense_trackers finance_lender finance_lenders financial_news financial_statement financial_statements forex forexs gst hipotecas
      hyperliquid hyperliquids insider_trade insider_trades invoice invoices kalshi kalshis month_end month_ends mortgage mortgages net_worth net_worths on_chain on_chains
      payroll payrolls perpetual_contract perpetual_contracts personal_expense personal_expenses polymarket polymarkets prediction_market prediction_markets quickbooks sba
      sec_edgar sec_edgars stocks`,
    medium: `
      bank banking bankings banks bitcoin bitcoins blockchain blockchains bond crypto cryptos ethereum ethereums finance finances financial financials hipoteca ledger ledgers
      lender lenders loan loans onchain onchains portfolio portfolios quickbook revenue_multiple revenue_multiples securities security solana solanas stock stripe stripes
      tariff tariffs tax taxe taxes trader traders trading tradings usdt vat wallet wallets yield yields`,
    weak: `
      budget budgets earning earnings economic economics economies economy expense expenses filing filings fund funds income incomes investment investments market markets
      payment payments price prices revenue revenues spending spendings ticker tickers token tokens trade trades usdc`,
  },
  food: {
    strong: `
      bakeries bakery cooking cookings food_ingredient food_ingredients groceries grocery meal_planning meal_plannings menu_item menu_items recipes restaurant restaurants wine`,
    medium: `
      cafe food grocery_list grocery_lists meal recipe`,
    weak: `
      ingredient ingredients kitchen kitchens menu`,
  },
  games_leisure: {
    strong: `
      arcade arcades astrologies astrology bazi browser_game browser_games chess esports football footballs godot godots horoscope horoscopes human_design human_designs i_ching
      i_chings igaming igamings live_music live_musics meme memes minecraft minecrafts nba nfl pokemon pokemons roblox robloxs sailing sailings soccer soccers sports_pick
      sports_picks sportsbook sportsbooks tarot tarots tv_watchlist tv_watchlists ufc`,
    medium: `
      anime animes esport game games gaming gamings movie movies movy sport sports steam steams`,
    weak: `
      club league leagues match matche matches matchs play player players`,
  },
  health: {
    strong: `
      ambulance ambulances clinical clinical_trial clinical_trials clinicals clinicaltrials dental dentals fitness healthcare healthcares hipaa hipaas medical_device
      medical_devices nutrition nutritions pubmed pubmeds workout workouts`,
    medium: `
      clinicaltrial drug drugs fda health healths hospital hospitals medical medicals medicine medicines patient patients pharmacies pharmacy sleep sleeps therapies therapy
      wellness`,
    weak: `
      care clinic clinics disease diseases doctor doctors trial trials`,
  },
  insurance: {
    strong: `
      certificate_of certificate_ofs health_insurance health_insurances insurance_agencies insurance_agency insurance_policies insurance_policy insurance_quote insurance_quotes
      vhis`,
    medium: `
      insurance insurances`,
    weak: `
      claim claims coverage coverages insurer insurers premium premiums`,
  },
  jobs: {
    strong: `
      career_framework career_frameworks cover_letter cover_letters equal_pay equal_pays freelancers hiring hirings job_application job_applications job_opening job_openings
      job_posting job_postings job_search job_searchs net_pay net_pays recruiter recruiters recruiting recruitings recruitment recruitments resume_builder resume_builders
      salaries salary`,
    medium: `
      career careers cv employer employers freelancer payslip payslips resume resumes`,
    weak: `
      candidate candidates job jobs`,
  },
  legal_government: {
    strong: `
      attorney attorneys case_law case_laws eu_ai eu_ais government_form government_forms lawyer lawyers legal_notice legal_notices legislation legislations legislative
      legislatives official_journal official_journals parliament parliaments patent patents prefeitura prefeituras procurement procurements public_tender public_tenders sam_gov
      sam_govs statutes tenders welfare welfares`,
    medium: `
      congress court courts gdpr government governments grant grants law laws legal legals legislature legislatures municipal municipals regulation regulations sanction
      sanctions senate senates statute tender`,
    weak: `
      article articles case compliance compliances contract contracts federal federals filing filings form forms license licenses official officials policies policy public
      publics regulatories regulatory rule rules`,
  },
  local_services: {
    strong: `
      appointment_booking appointment_bookings barber barbers cleaning_service cleaning_services contractors dentist dentists home_service home_services job_request
      job_requests local_business local_businesse local_businesses nannies nanny plumbers pressure_washing pressure_washings salon salons service_area service_areas spas
      wedding weddings`,
    medium: `
      appointment appointments booking bookings cleaning cleanings contractor plumber plumbing plumbings repair repairs reservation reservations`,
    weak: `
      area areas availabilities availability hour hours local locals quote quotes request requests schedule schedules service services venue venues visit visits`,
  },
  maps_weather: {
    strong: `
      geocode geocodes geocoding geocodings geospatial geospatials gtfs hourly_forecast hourly_forecasts isochrones openstreetmap openstreetmaps postal_code postal_codes
      weather weathers`,
    medium: `
      gis isochrone latitude latitudes longitude longitudes postal postals zipcode zipcodes`,
    weak: `
      address addresse addresses city coordinate coordinates forecast forecasts geo location locations map maps`,
  },
  marketing: {
    strong: `
      ad_campaign ad_campaigns adwords affiliate_offer affiliate_offers ai_visibilities ai_visibility apple_ads aso b2b_marketing b2b_marketings b2b_prospect b2b_prospects
      backlinks brand_visibilities brand_visibility cpa_affiliate cpa_affiliates google_ads keyword_research keyword_researchs lead_generation lead_generations link_building
      link_buildings linkedin_post linkedin_posts meta_ads paid_ads search_visibilities search_visibility seo video_ad video_ads`,
    medium: `
      ads advertising advertisings adword backlink campaign campaigns copywriting copywritings facebook facebooks influencer influencers instagram instagrams lead leads
      linkedin linkedins marketing marketings newsletter newsletters outreach outreachs ppc pr_distribution pr_distributions press_release press_releases prospect prospects
      tiktok tiktoks`,
    weak: `
      ad audience audiences brand brands competitor competitors content contents funnel funnels keyword keywords post posts publish publishs ranking rankings social socials
      twitter twitters ugc`,
  },
  media: {
    strong: `
      3d_model 3d_models ableton abletons background_remover background_removers ffmpeg ffmpegs image_generation image_generations logo_design logo_designs midjourney
      midjourneys subtitles text_to_speech text_to_speechs transcription transcriptions tts video_caption video_captions`,
    medium: `
      animation animations audio audios caption captions image images music musics photo photos podcast podcasts song songs spotifies spotify subtitle transcribe transcribes
      transcript transcripts video videos youtube youtubes`,
    weak: `
      background backgrounds clip clips design designs generate generates logo media medias png recording recordings render renders stream streams svg visual visuals voice
      voices`,
  },
  news: {
    strong: `
      ai_news breaking_news daily_news news_answer news_answers news_api news_apis news_article news_articles news_search news_searchs`,
    medium: `
      headline headlines news`,
    weak: `
      article articles dailies daily press source sources stories story`,
  },
  productivity: {
    strong: `
      airtable airtables apple_reminder apple_reminders asana asanas bitrix24 bitrix24s clickup clickups confluence confluences crm helpdesk helpdesks hubspot hubspots jira
      kanban kanbans linear_app linear_apps meeting_room meeting_rooms meeting_transcript meeting_transcripts obsidian obsidians odoo openproject openprojects
      project_management project_managements salesforce salesforces task_management task_managements todoist todoists trello trellos zendesk zendesks`,
    medium: `
      calendar calendars notion notions reminder reminders slack slacks teamwork teamworks todo todos wiki`,
    weak: `
      goal goals meeting meetings note notes planner planners project projects task tasks team teams ticket tickets workflow workflows workspace workspaces`,
  },
  real_estate: {
    strong: `
      apartment_hunting apartment_huntings apartment_listing apartment_listings bodenrichtwerte bodenrichtwertes building_permit building_permits development_site
      development_sites floor_plan floor_plans new_build new_builds property_data property_datas property_listing property_listings real_estate real_estates realestate
      realestates realtor realtors rent_affordabilities rent_affordability rental_yield rental_yields sale_price sale_prices short_term_rental short_term_rentals zillow zillows
      zoning zonings`,
    medium: `
      apartment apartments cre housing housings landlord landlords rent rental rentals`,
    weak: `
      estate estates home homes listing listings parcel parcels properties property tenant tenants underwriting underwritings`,
  },
  science_research: {
    strong: `
      arxiv arxivs bioinformatics chemistries chemistry genomics literature_review literature_reviews open_access peer_reviewed peer_revieweds research_publication
      research_publications web_of web_ofs wet_lab wet_labs`,
    medium: `
      bioinformatic biologies biology genomic literature literatures physic physics protein proteins scientific scientifics`,
    weak: `
      cite paper papers publication publications research researchs science sciences studies study`,
  },
  security: {
    strong: `
      1password 1passwords cve cves cybersecurities cybersecurity identity_verification identity_verifications infosec infosecs kyc malware malwares osint osints pentest
      pentests phishing phishings ransomware ransomwares sbom secrets_locallies secrets_locally siem virustotal virustotals`,
    medium: `
      aml firewall firewalls fraud frauds securities security threat threats vulnerabilities vulnerability`,
    weak: `
      audit audits compliance compliances encrypted encrypteds encryption encryptions policies policy privacies privacy risk scan secret secrets secure secures`,
  },
  statistics_open_data: {
    strong: `
      census_bureau census_bureaus dados_aberto dados_abertos datos_abierto datos_abiertos economic_indicator economic_indicators eurostat eurostats macroeconomic
      macroeconomics national_statistic national_statistics official_statistic official_statistics open_data open_datas public_dataset public_datasets statistics_office
      statistics_offices unicef unicefs world_bank world_banks`,
    medium: `
      censu census demographic demographics fred indicator indicators statistic statistical statisticals statistics`,
    weak: `
      countries country data dataset datasets economic economics official officials population populations public publics region regions`,
  },
  transport_logistics: {
    strong: `
      border_wait border_waits cargo cargos customs electric_vehicle electric_vehicles ev_charging ev_chargings freight freights hgv import_duties import_duty moving_companies
      moving_company public_transport public_transports taxi_fleet taxi_fleets used_cars vehicle_position vehicle_positions`,
    medium: `
      cars driver drivers logistic logistics motorcycle motorcycles taxi transit transits trucking truckings vehicle vehicles`,
    weak: `
      car deliveries delivery fleet fleets import imports route routes shipping shippings trip trips`,
  },
  travel_hospitality: {
    strong: `
      airline airlines airport_transfer airport_transfers esim flights guesthouse guesthouses hotels itineraries itinerary luxury_villa luxury_villas national_park
      national_parks theme_park theme_parks tourist tourists vacation_rental vacation_rentals`,
    medium: `
      airport airports chauffeur chauffeurs destination destinations flight hotel stay stays travel travels trip trips villa villas visitor visitors`,
    weak: `
      booking bookings dining dinings guide guides place places tour tours visit visits`,
  },
  web_search: {
    strong: `
      any_website any_websites crawler crawlers playwright playwrights puppeteer puppeteers scraper scrapers scraping scrapings searxng searxngs serp url_extraction
      url_extractions web_reader web_readers web_scraping web_scrapings website_screenshot website_screenshots`,
    medium: `
      crawl crawling crawlings crawls scrape scrapes screenshot screenshots`,
    weak: `
      browser browsers extract extracts google googles markdown markdowns page pages search searchs url urls web website websites`,
  },
  website_building: {
    strong: `
      html_preview html_previews landing_page_builder landing_page_builders link_in link_ins publish_web publish_webpage publish_webpages publish_webs qr_code qr_codes
      short_link short_links site_builder site_builders squarespace squarespaces static_site static_sites webflow webflows website_builder website_builders website_widget
      website_widgets wix wordpress`,
    medium: `
      blog cms landing_page landing_pages subdomain subdomains widget widgets`,
    weak: `
      embed embeds form forms hosting hostings html link links page pages publish publishs share shares site web website websites`,
  },
} as const satisfies Record<string, PurposeWords>;

/** 서버 이름에 들어 있어도 점수를 더하지 않는 흔한 말 */
export const GENERIC_WORDS = `
  ad address agent agents api apps audit brand build business care chat city cloud code companies company content context contracts country daily data delivery design
  document documents file files guide learn license links local location map maps market marketplace markets match media memory message messages model models news notes
  official order orders page pages paper papers places play policy posts power price prices product products project projects prompt public publish quote quotes receipt
  receipts request research risk rules search send services share site social storage store task tasks team test tests trust url visit visual web website workflows`;
