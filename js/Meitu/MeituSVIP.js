/*
 * Meitu SVIP - Wink / Meitu Xiuxiu / BeautyCam / Meitu family
 * Author : Xwuan (ie.1w3n)
 * Version: 2026.12.26
 *
 * Working:
 *   - Wink (api-sub.meitu.com, api-sub-backup.meitu.com):
 *       /v2/user/vip_info.json, vip_info_by_group.json, info_by_entrance.json
 *       /v2/user/login_limit_check.json, /v2/transaction/permission_check.json
 *       /v2/contract/sub/get_valid_contract.json (and get_all_valid_contract)
 *       /v2/function/user/check.json, consume.json, /v2/function/strategy/free.json
 *       /v2/entrance/products_by_function.json, /user/rights_package.json
 *       /v1/meidou/account/balance.json, /v1/virtual/account/balance.json
 *       popup endpoints (popup_config, repeat_purchase_popup, pop_ups,
 *       vip_popup_product_brief) -> data = null
 *       login_vip_check.json is kept unchanged (different token schema)
 *   - Wink Vesdk (vesdk.meitu.com):
 *       /subscribe/* (portrait enhance, meidou/func limit, consume)
 *       /meitu_ai/valid
 *   - api-*.meitu.com    : same user/vip_info endpoints (Chic, HaiBao, DanBo, ...)
 *   - *.xiuxiu.meitu.com : vip/prompt, vip_show, new_sub_detail, vip_navigation, user/show,
 *                          user/info_by_entrance, center/user_info, home/home
 *   - api.posters.meitu.com : center/user_rights.json, center/user_rights_consume.json
 *
 * Notes:
 *   - Keep every original field, only overwrite the fields needed for SVIP.
 *   - If the body is not JSON, HTTP status is not 200, the JSON envelope is an error,
 *     "data" is missing/not an object, or the URL is unknown, return the original response.
 *   - Wink uses numeric VipInfoData fields (milliseconds, order ids, membership id 4),
 *     membership.display_name "Wink会员"; level 29 is the Wink SVIP level.
 */

(function () {
  "use strict";

  var VERSION = "2026.12.26";
  var FAR_FUTURE_MS = "4092599349000"; // 2099-09-09 UTC, milliseconds (Meitu generic)
  var FAR_FUTURE_S = 4092599349;       // same date, seconds
  var CUTOUT_COUNT = 9999999;

  /* Wink (method 2026): 2036-01-01 00:00:00 UTC, numeric fields only. */
  var WINK_EXPIRY_MS = 2082758400000;
  var WINK_EXPIRY_S = 2082758400;
  var WINK_EXPIRE_DAYS = 3650;
  var WINK_GID = "1230010086";
  var WINK_ORDER_ID = 7069961436340181000;
  var WINK_SUB_ORDER_ID = 7069961436604423000;
  var WINK_PRODUCT_ID = 7069961436340180000;
  var WINK_MEMBER_ID = 4;
  var WINK_SVIP_LEVEL = 29;
  var WINK_LEVEL_NAME = "SVIP会员";
  var WINK_QUOTA = 9999;
  var WINK_BALANCE = 999999;
  var WINK_CONTRACT_PRODUCT = "com.meitu.wink.vip.year";

  function log(message) {
    try {
      console.log("[MeituSVIP " + VERSION + "] " + message);
    } catch (e) {}
  }

  function finish(body) {
    if (typeof body === "string") {
      $done({ body: body });
    } else {
      $done({});
    }
  }

  function getBody() {
    if (typeof $response === "undefined" || !$response) return null;
    if (typeof $response.body === "string") return $response.body;
    return null;
  }

  function getHeader(headers, name) {
    if (!headers) return "";
    var lower = String(name).toLowerCase();
    for (var key in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, key) && String(key).toLowerCase() === lower) {
        return String(headers[key] || "");
      }
    }
    return "";
  }

  function asObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function copyInto(target, source) {
    if (!source || typeof source !== "object") return target;
    for (var key in source) {
      if (Object.prototype.hasOwnProperty.call(source, key)) target[key] = source[key];
    }
    return target;
  }

  function isBlankId(value) {
    if (value === null || value === undefined) return true;
    var s = String(value).trim();
    return s === "" || s === "0" || s === "null" || s === "undefined";
  }

  /*
   * App profiles. membership.id and display_name are different for each Meitu app
   * (Wink = 4, Meitu Xiuxiu = 7, DanBo = 9, Chic = 2, AirBrush = 3001).
   */
  var APP_PROFILES = {
    wink: { memberId: "4", memberName: "Wink会员", winkSchema: true },
    xiuxiu: { memberId: "7", memberName: "", vipType: 101 },
    meitubaby: { memberId: "9", memberName: "蛋啵普通会员" },
    chic: { memberId: "2", memberName: "Chic订阅会员" },
    airbrush: { memberId: "3001", memberName: "AirBrush VIP" },
    beautycam: {},
    generic: {}
  };

  function detectApp(url, ua) {
    var u = String(url || "").toLowerCase();
    var a = String(ua || "").toLowerCase();

    if (u.indexOf("xiuxiu.meitu.com") !== -1 || u.indexOf("api.posters.meitu.com") !== -1) return "xiuxiu";
    if (a.indexOf("xiuxiu") !== -1 || a.indexOf("mtxx") !== -1) return "xiuxiu";
    if (a.indexOf("wink") !== -1 || u.indexOf("wink") !== -1) return "wink";
    if (a.indexOf("airbrush") !== -1 || u.indexOf("airbrush") !== -1) return "airbrush";
    if (a.indexOf("danbo") !== -1 || a.indexOf("meitubaby") !== -1) return "meitubaby";
    if (a.indexOf("meiyan") !== -1 || a.indexOf("beautycam") !== -1) return "beautycam";
    if (a.indexOf("chic") !== -1) return "chic";
    return "generic";
  }

  /* Wink original responses identify themselves by membership id 4 / "Wink" name. */
  function looksLikeWink(original) {
    var source = asObject(original);
    var member = asObject(source.membership);
    if (!isBlankId(member.id) && String(member.id).trim() === "4") return true;
    if (member.display_name && /wink/i.test(String(member.display_name))) return true;
    if (source.gid !== undefined && String(source.gid) === WINK_GID) return true;
    return false;
  }

  /* Error envelope: leave it untouched so the app can handle the server error. */
  function isErrorEnvelope(json) {
    if (!isObject(json)) return false;
    if (json.code !== undefined && json.code !== null && json.code !== "") {
      if (!isFinite(Number(json.code)) || Number(json.code) !== 0) return true;
    }
    if (json.ret !== undefined && json.ret !== null && json.ret !== "") {
      if (!isFinite(Number(json.ret)) || Number(json.ret) !== 0) return true;
    }
    if (json.error_code !== undefined && json.error_code !== null && json.error_code !== "") {
      var ec = String(json.error_code).trim();
      if (ec !== "0" && ec !== "00000" && ec !== "" && Number(ec) !== 0) return true;
    }
    if (json.success === false) return true;
    return false;
  }

  function buildContracts(source) {
    var list = Array.isArray(source.valid_contract_info) ? source.valid_contract_info : [];
    var baseId = !isBlankId(source.active_order_id) ? String(source.active_order_id) : "666666666666666666";
    var productId = !isBlankId(source.active_product_id) ? String(source.active_product_id) : "0";
    var out = [];
    var i;

    if (list.length === 0) {
      out.push({
        product_id: productId,
        sub_period: 3,
        valid_time: FAR_FUTURE_MS,
        platform: 2,
        contract_status: 2,
        contract_id: baseId,
        pay_channel: "iap",
        invalid_time: FAR_FUTURE_MS,
        sub_period_duration: 1
      });
      return out;
    }

    for (i = 0; i < list.length; i++) {
      var item = {};
      copyInto(item, asObject(list[i]));
      item.valid_time = FAR_FUTURE_MS;
      item.invalid_time = FAR_FUTURE_MS;
      item.contract_status = 2;
      if (item.platform === undefined || item.platform === null) item.platform = 2;
      if (!item.pay_channel) item.pay_channel = "iap";
      if (isBlankId(item.product_id)) item.product_id = productId;
      if (isBlankId(item.contract_id)) item.contract_id = baseId;
      out.push(item);
    }
    return out;
  }

  /*
   * Wink VipInfoData (APK 3.22+ / iOS): all time/order/membership ids are numbers.
   * sub_type 3 = SVIP, membership level 29 = SVIP (4 = normal VIP), id 4 = Wink.
   * Both membership and membership_candidates are set to SVIP so the app does not
   * fall back to a normal/VIP candidate.
   */
  function buildWinkVipInfo(original, profile) {
    var source = asObject(original);
    var out = {};
    copyInto(out, source);
    var now = Date.now();

    var oldMember = asObject(source.membership);
    var member = {};
    copyInto(member, oldMember);
    member.id = WINK_MEMBER_ID;
    member.display_name = profile && profile.memberName ? profile.memberName : "Wink会员";
    member.level = WINK_SVIP_LEVEL;
    member.level_name = WINK_LEVEL_NAME;
    member.gid = WINK_GID;

    var accountId = source.account_id;
    if (isBlankId(accountId) && !isBlankId(source.uid)) accountId = source.uid;
    out.account_type = source.account_type !== undefined && source.account_type !== null ? source.account_type : 1;
    out.account_id = !isBlankId(accountId) ? accountId : 1666666666;

    out.is_vip = true;
    out.use_vip = true;
    out.is_svip = true;
    out.have_valid_contract = true;
    out.in_trial_period = false;
    out.in_grace_period = false;
    out.show_renew_flag = false;
    out.question_mark_flag = false;

    out.sub_type = 3;
    out.active_sub_type = 3;
    out.sub_type_name = "续期";
    out.active_sub_type_name = "续期";
    out.derive_type = 1;
    out.derive_type_name = "普通会员";
    out.period_type = 1;
    out.contract_status = 1;
    out.limit_type = 0;
    out.active_promotion_status = 0;
    out.active_sub_period = 1;
    out.active_sub_period_duration = 1;

    out.valid_time = now;
    out.invalid_time = WINK_EXPIRY_MS;
    out.current_order_invalid_time = WINK_EXPIRY_MS;
    out.trial_period_invalid_time = 0;
    out.grace_period_invalid_time = 0;
    out.expire_days = WINK_EXPIRE_DAYS;

    out.active_order_id = WINK_ORDER_ID;
    out.active_sub_order_id = WINK_SUB_ORDER_ID;
    if (isBlankId(source.active_product_id)) {
      out.active_product_id = WINK_PRODUCT_ID;
    }

    out.membership = member;

    var candsSource = Array.isArray(source.membership_candidates) ? source.membership_candidates : [];
    var cands = [];
    var i;
    if (candsSource.length === 0) candsSource = [{}];
    for (i = 0; i < candsSource.length; i++) {
      var cand = {};
      copyInto(cand, asObject(candsSource[i]));
      cand.membership_name = member.display_name;
      cand.membership_id = WINK_MEMBER_ID;
      cand.level = WINK_SVIP_LEVEL;
      cand.level_name = WINK_LEVEL_NAME;
      cand.valid_time = now;
      cand.invalid_time = WINK_EXPIRY_MS;
      cand.status = 1;
      cand.status_name = "有效";
      cands.push(cand);
    }
    out.membership_candidates = cands;

    if (Array.isArray(source.valid_contract_info)) {
      var contracts = [];
      for (i = 0; i < source.valid_contract_info.length; i++) {
        var c = {};
        copyInto(c, asObject(source.valid_contract_info[i]));
        if (isBlankId(c.product_id)) c.product_id = WINK_CONTRACT_PRODUCT;
        c.valid_time = now;
        c.invalid_time = WINK_EXPIRY_MS;
        c.contract_status = 2;
        contracts.push(c);
      }
      out.valid_contract_info = contracts;
    }

    return out;
  }

  /*
   * Payload for /user/vip_info_by_group.json and /user/vip_info.json (non-Wink apps).
   * sub_type 3 = SVIP, membership level 2 = 高级会员.
   */
  function buildVipInfo(original, app) {
    var source = asObject(original);
    var profile = APP_PROFILES[app] || APP_PROFILES.generic;
    if (profile.winkSchema || (app === "generic" && looksLikeWink(source))) {
      return buildWinkVipInfo(source, APP_PROFILES.wink);
    }

    var out = {};
    copyInto(out, source);

    var oldMember = asObject(source.membership);

    var memberId = oldMember.id;
    if (isBlankId(memberId)) memberId = profile.memberId || "4";

    var displayName = oldMember.display_name !== undefined && oldMember.display_name !== null
      ? String(oldMember.display_name)
      : "";
    if (displayName === "") displayName = profile.memberName || "";

    var member = {};
    copyInto(member, oldMember);
    member.id = String(memberId);
    member.display_name = displayName;
    member.level = 2;
    member.level_name = "高级会员";

    var accountId = source.account_id;
    if (isBlankId(accountId) && !isBlankId(source.uid)) accountId = source.uid;

    out.account_type = source.account_type !== undefined && source.account_type !== null ? source.account_type : 1;
    out.account_id = !isBlankId(accountId) ? String(accountId) : "1666666666";

    out.is_vip = true;
    out.use_vip = true;
    out.have_valid_contract = true;
    out.in_trial_period = false;
    out.in_grace_period = false;

    out.sub_type = 3;
    out.active_sub_type = 2;
    out.sub_type_name = "续期";
    out.active_sub_type_name = "续期";
    out.derive_type = 1;
    out.derive_type_name = "普通会员";
    out.limit_type = 0;
    out.active_promotion_status = 2;
    out.active_promotion_status_list = [2, 6];
    out.show_renew_flag = false;

    out.trial_period_invalid_time = FAR_FUTURE_MS;
    out.current_order_invalid_time = FAR_FUTURE_MS;
    out.valid_time = FAR_FUTURE_MS;
    out.invalid_time = FAR_FUTURE_MS;

    out.active_product_id = source.active_product_id !== undefined && source.active_product_id !== null
      ? String(source.active_product_id)
      : "0";
    out.active_order_id = !isBlankId(source.active_order_id)
      ? String(source.active_order_id)
      : "666666666666666666";
    out.active_sub_order_id = !isBlankId(source.active_sub_order_id)
      ? String(source.active_sub_order_id)
      : String(out.active_order_id);

    out.membership = member;
    if (profile.vipType !== undefined) out.vip_type = profile.vipType;
    out.valid_contract_info = buildContracts(source);

    return out;
  }

  function buildVipCard(original) {
    var card = {};
    copyInto(card, asObject(original));

    if (card.id === undefined || card.id === null) card.id = "666666666666666666";
    if (card.id_str === undefined || card.id_str === null) card.id_str = String(card.id);
    if (card.uid === undefined || card.uid === null) card.uid = 1666666666;
    card.valid_time = FAR_FUTURE_S;
    card.in_valid_time = FAR_FUTURE_S;
    card.sub_type = 3;
    if (card.sub_biz_type === undefined || card.sub_biz_type === null) card.sub_biz_type = 1;
    if (card.avatar_url === undefined || card.avatar_url === null) card.avatar_url = "";
    card.is_expire = 0;
    card.expire_days = -66666;
    if (card.gid === undefined || card.gid === null) card.gid = 1234567890;
    card.vip_type = 101;
    if (card.platform === undefined || card.platform === null) card.platform = 2;
    if (!card.sub_name) card.sub_name = "包年";
    if (card.renew === undefined || card.renew === null) card.renew = 2;
    if (card.s === undefined || card.s === null) card.s = 0;
    card.is_valid_user = 1;
    if (card.create_time === undefined || card.create_time === null) card.create_time = 1666666666;
    if (card.screen_name === undefined || card.screen_name === null) card.screen_name = "";
    return card;
  }

  function applyPromptQuery(data) {
    var out = {};
    copyInto(out, asObject(data));
    out.home_btn_prompt = "立即查看";
    out.if_transfer = 0;
    out.pay_interval = 3000;
    out.beautify_prompt = "";
    out.home_prompt = "会员有效期至2099/09/09";
    out.svip_bubble_text = "粉钻SVIP：有效期至2099/09/09\n粉钻VIP：有效期至2099/09/99";
    out.beautify_btn_prompt = "";
    out.request_time = 1666666666666;
    return out;
  }

  function applyVipShow(data) {
    var source = asObject(data);
    var out = {};
    copyInto(out, source);

    if (out.id === undefined || out.id === null) out.id = "666666666666666666";
    if (out.id_str === undefined || out.id_str === null) out.id_str = String(out.id);
    if (out.uid === undefined || out.uid === null) out.uid = 1666666666;
    if (out.screen_name === undefined || out.screen_name === null) out.screen_name = "";
    if (out.avatar_url === undefined || out.avatar_url === null) out.avatar_url = "";
    if (out.gid === undefined || out.gid === null) out.gid = 1234567890;
    if (out.create_time === undefined || out.create_time === null) out.create_time = 1666666666;

    out.valid_time = FAR_FUTURE_S;
    out.in_valid_time = FAR_FUTURE_S;
    out.sub_type = 3;
    out.expire_days = -66666;
    out.s = 1;
    out.vip_type = 101;
    out.platform = 2;
    out.sub_name = "包年";
    out.renew = 2;
    out.is_valid_user = 1;
    out.sub_biz_type = 1;
    out.is_expire = 0;
    return out;
  }

  function applySubDetail(data) {
    var out = {};
    copyInto(out, asObject(data));

    delete out.materials;
    delete out.prices;
    delete out.new_version_rotograms;

    out.vip_sign_info = {
      sub_type: 3,
      renew_status: 1,
      show_auto_renew: 1,
      next_withhold_amount: 16800,
      withhold_currency_symbol: "¥",
      next_withhold_date: "2099-09-09",
      pay_channel: "苹果支付",
      do_pop_up: false
    };
    out.vip_power_num = 999999;
    out.new_power_num = 999999;
    out.welfare_center_num = 999999;
    out.exchange_vip = 0;
    out.platform = 2;
    out.renew = 1;
    out.is_new_vipsub = 0;
    out.s = 1;
    out.expire_days = -66666;
    out.sub_type = 3;
    out.old_vip_type = 4;
    out.valid_time = FAR_FUTURE_S;
    out.invalid_time = FAR_FUTURE_S;
    out.is_expire = 0;
    out.rights_page_vip_btn_title = "立即解锁";
    out.rights_page_svip_btn_title = "立即解锁";
    out.hbp_vip = {
      sub_type: 3,
      valid_time: FAR_FUTURE_S,
      renew: 1,
      expire_days: -66666,
      is_expire: 0,
      in_valid_time: FAR_FUTURE_S,
      s: 0
    };
    out.sub_biz_type = 1;
    out.vip_type = 101;
    out.xx_vip = {
      sub_type: 3,
      valid_time: FAR_FUTURE_S,
      renew: 1,
      expire_days: -66666,
      is_expire: 0,
      in_valid_time: FAR_FUTURE_S,
      s: 0
    };
    return out;
  }

  function applyNavigation(data) {
    var out = {};
    copyInto(out, asObject(data));

    delete out.rights;
    delete out.navigation_card_list;
    delete out.config_list;
    delete out.pendant;

    out.vip_type = 101;
    out.display_vip_time = 1;
    out.display_vip_type = 2;
    out.hbp_vip = buildVipCard(out.hbp_vip);
    out.xx_vip = buildVipCard(out.xx_vip);
    return out;
  }

  function applyUserShow(data, app) {
    var out = {};
    copyInto(out, asObject(data));

    out.is_vip = true;
    out.use_vip = true;
    if (app === "xiuxiu") out.vip_type = 101;

    if (app === "xiuxiu") {
      out.vip_icon = "https://xximg1.meitudata.com/6948531747980333892.png";
    } else if (app === "wink") {
      out.vip_icon = "https://xximg1.meitudata.com/6948531818264286440.png";
    }

    out.follower_count = 999000;
    out.fan_count = 999000;
    out.be_like_count = 999000;
    if (Object.prototype.hasOwnProperty.call(out, "favorites_count")) out.favorites_count = 999000;
    return out;
  }

  function applyCenterUserInfo(data, app) {
    var out = {};
    copyInto(out, asObject(data));

    out.vip_end_time = FAR_FUTURE_S;
    out.valid_time = FAR_FUTURE_S;
    out.invalid_time = FAR_FUTURE_S;
    out.is_vip = true;
    out.is_expire = 0;
    out.sub_type = 3;
    if (app === "xiuxiu") out.vip_type = 101;
    return out;
  }

  function mergeRightsInfo(original) {
    var list = Array.isArray(original) ? original.slice(0) : [];
    var found = false;

    for (var i = 0; i < list.length; i++) {
      var item = {};
      copyInto(item, asObject(list[i]));
      if (item.commodity_id === "shejishi.cutout") {
        item.commodity_count = CUTOUT_COUNT;
        item.show_tips = "抠图剩余张数：" + CUTOUT_COUNT + " 张 >";
        item.link_words = CUTOUT_COUNT + " 张 >";
        if (!item.commodity_unit) item.commodity_unit = "2";
        list[i] = item;
        found = true;
      }
    }

    if (!found) {
      list.unshift({
        show_tips: "抠图剩余张数：" + CUTOUT_COUNT + " 张 >",
        commodity_unit: "2",
        link_words: CUTOUT_COUNT + " 张 >",
        commodity_id: "shejishi.cutout",
        commodity_count: CUTOUT_COUNT
      });
    }
    return list;
  }

  function applyInfoByEntrance(data, app) {
    var out = {};
    copyInto(out, asObject(data));

    out.vip_info = buildVipInfo(asObject(out.vip_info), app);
    if (out.account_type === undefined || out.account_type === null) out.account_type = 1;
    out.account_id = !isBlankId(out.account_id) ? String(out.account_id) : String(out.vip_info.account_id);
    out.rights_info = mergeRightsInfo(out.rights_info);
    return out;
  }

  /* ======================================================================
   * Wink specific handlers (api-sub.meitu.com)
   * ====================================================================== */

  function setNumLike(target, key, value) {
    if (typeof target[key] === "string") {
      target[key] = String(value);
    } else {
      target[key] = value;
    }
  }

  function patchFunctionItem(item) {
    if (!isObject(item)) return;
    item.is_free = true;
    item.is_vip = true;
    item.have_permission = true;
    item.free_count = WINK_QUOTA;
    item.right_count = WINK_QUOTA;
    item.limit_val = WINK_QUOTA;
    item.total_num = WINK_QUOTA;
    item.free_num = WINK_QUOTA;
    item.left_count = WINK_QUOTA;
    item.consume_count = 0;
    item.use_num = 0;
  }

  /* /v2/function/user/check.json, consume.json, strategy/free.json, products_by_function */
  function applyWinkQuotaData(data) {
    data.result = true;
    data.is_free = true;
    data.is_vip = true;
    data.have_permission = true;
    data.free_count = WINK_QUOTA;
    data.right_count = WINK_QUOTA;
    data.limit_val = WINK_QUOTA;
    data.total_num = WINK_QUOTA;
    data.use_num = 0;
    data.consume_count = 0;
    data.consume_status = 1;
    data.status = 1;
    if (Array.isArray(data.function_list)) {
      for (var i = 0; i < data.function_list.length; i++) patchFunctionItem(data.function_list[i]);
    }
    if (Array.isArray(data.items)) {
      for (var j = 0; j < data.items.length; j++) patchFunctionItem(data.items[j]);
    }
  }

  /* /v2/transaction/permission_check.json */
  function applyWinkPermission(data) {
    data.has_permission = true;
    data.status = 1;
    if (data.result !== undefined) data.result = true;
    if (data.is_valid !== undefined) data.is_valid = true;
    if (data.valid !== undefined) data.valid = 1;
  }

  function patchContractItem(item) {
    if (!isObject(item)) return;
    item.is_valid = true;
    item.status = 1;
    if (item.contract_status === undefined) item.contract_status = 1;
    if (item.period_type === undefined) item.period_type = 1;
    if (isBlankId(item.product_id)) item.product_id = WINK_CONTRACT_PRODUCT;
    if (typeof item.end_time === "string") item.end_time = String(WINK_EXPIRY_MS);
    else if (item.end_time !== undefined) item.end_time = WINK_EXPIRY_MS;
    if (typeof item.invalid_time === "string") item.invalid_time = String(WINK_EXPIRY_MS);
    else if (item.invalid_time !== undefined) item.invalid_time = WINK_EXPIRY_MS;
    if (typeof item.valid_time === "string") item.valid_time = String(Date.now());
    else if (item.valid_time !== undefined) item.valid_time = Date.now();
    if (typeof item.start_time === "string") item.start_time = String(Date.now());
    else if (item.start_time !== undefined) item.start_time = Date.now();
    if (typeof item.expire_time === "string") item.expire_time = String(WINK_EXPIRY_S);
    else if (item.expire_time !== undefined) item.expire_time = WINK_EXPIRY_S;
  }

  /* /v2/contract/sub/get_valid_contract.json (+ get_all_valid_contract) */
  function applyWinkContract(data) {
    var i;
    if (Array.isArray(data)) {
      if (data.length === 0) return false;
      for (i = 0; i < data.length; i++) patchContractItem(data[i]);
      return true;
    }
    if (isObject(data)) {
      var changed = false;
      if (isObject(data.contract)) {
        patchContractItem(data.contract);
        changed = true;
      }
      if (Array.isArray(data.contract_list)) {
        for (i = 0; i < data.contract_list.length; i++) patchContractItem(data.contract_list[i]);
        changed = true;
      }
      if (Array.isArray(data.valid_contract_info)) {
        for (i = 0; i < data.valid_contract_info.length; i++) patchContractItem(data.valid_contract_info[i]);
        changed = true;
      }
      if (data.is_valid !== undefined) {
        data.is_valid = true;
        changed = true;
      }
      if (data.have_valid_contract !== undefined) {
        data.have_valid_contract = true;
        changed = true;
      }
      if (!changed && (data.contract_id !== undefined || data.product_id !== undefined)) {
        patchContractItem(data);
        changed = true;
      }
      return changed;
    }
    return false;
  }

  /* /user/rights_package.json */
  function applyWinkRightsPackage(data) {
    var rp = isObject(data.rights_package) ? data.rights_package : {};
    rp.in_use = 1;
    rp.photo_free_total = WINK_QUOTA;
    rp.photo_free_used = 0;
    rp.photo_free_left = WINK_QUOTA;
    rp.duration_free_total = 999999;
    rp.duration_free_used = 0;
    rp.duration_free_left = 999999;
    rp.valid_days = WINK_QUOTA;
    rp.remaining_days = WINK_QUOTA;
    data.rights_package = rp;
    return true;
  }

  var WINK_BALANCE_KEYS = {
    balance: 1, coin_balance: 1, gift_balance: 1, paid_balance: 1, total_balance: 1,
    available_balance: 1, meidou: 1, meidou_balance: 1, coin: 1, coins: 1
  };

  /* /v1/meidou/account/balance.json, /v1/virtual/account/balance.json */
  function applyWinkBalance(data) {
    var changed = false;
    for (var key in data) {
      if (Object.prototype.hasOwnProperty.call(data, key) && WINK_BALANCE_KEYS[key.toLowerCase()]) {
        var value = data[key];
        if (typeof value === "number" || (typeof value === "string" && /^-?\d+$/.test(value.trim()))) {
          setNumLike(data, key, WINK_BALANCE);
          changed = true;
        }
      }
    }
    if (!changed) {
      data.balance = WINK_BALANCE;
      changed = true;
    }
    return changed;
  }

  /* ======================================================================
   * Wink Vesdk handlers (vesdk.meitu.com)
   * ====================================================================== */

  function patchFreeCountItem(item) {
    if (!isObject(item)) return;
    item.limit_flag = 1;
    item.limit_type = 1;
    item.total_num = WINK_QUOTA;
    item.free_num = WINK_QUOTA;
    item.use_num = 0;
    item.result = true;
    item.can_share = 1;
    item.preview_flag = 0;
    item.status = 1;
  }

  function patchConsumeItem(item, index) {
    if (!isObject(item)) return;
    item.res = 1;
    item.result = true;
    item.msg = "";
    item.limit_flag = 1;
    item.limit_type = 1;
    item.total_num = WINK_QUOTA;
    item.free_num = WINK_QUOTA;
    item.use_num = 0;
    if (!item.subscribe_task_id || typeof item.subscribe_task_id !== "string") {
      item.subscribe_task_id = "wink_" + index + "_" + Date.now();
    }
    if (!item.task_id || typeof item.task_id !== "string") {
      item.task_id = "wink_" + index + "_" + Date.now() + "_task";
    }
  }

  function applyWinkVesdk(obj, path) {
    var lower = String(path || "").toLowerCase();
    var resp = isObject(obj.response) ? obj.response : (isObject(obj.data) ? obj.data : null);
    if (!resp) return false;

    if (isObject(obj.meta)) {
      if (obj.meta.code !== undefined) obj.meta.code = 0;
      if (obj.meta.error !== undefined) obj.meta.error = "";
    }

    if (lower.indexOf("portrait_enhance_right_valid") !== -1) {
      resp.single_purchase_valid = 1;
      resp.is_valid = true;
      resp.have_permission = true;
      resp.share_limit_left_num = WINK_QUOTA;
      resp.motivate_total_num = WINK_QUOTA;
      resp.limit_flag = 0;
      resp.total_num = WINK_QUOTA;
      resp.free_num = WINK_QUOTA;
      resp.left_num = WINK_QUOTA;
      return true;
    }

    if (/meidou_func_limit_valid|exclusive_func_limit_query|policy_func_limit_query/.test(lower)) {
      resp.need_recharge_coin = false;
      resp.need_cost_free_num = 0;
      resp.coin_recharge_flag = 0;
      resp.vip_type = 1;
      resp.is_vip = true;
      resp.photo_right_left = WINK_QUOTA;
      resp.photo_avail_left = WINK_QUOTA;
      resp.photo_current_free = WINK_QUOTA;
      resp.photo_difference = 0;
      resp.photo_difference_cost_coin = 0;
      resp.photo_free_total = WINK_QUOTA;
      resp.photo_free_left = WINK_QUOTA;
      resp.photo_free_used = 0;
      resp.duration_right_left = WINK_QUOTA;
      resp.duration_avail_left = WINK_QUOTA;
      resp.duration_current_free = WINK_QUOTA;
      resp.duration_difference = 0;
      resp.duration_difference_cost_coin = 0;
      resp.duration_free_total = WINK_QUOTA;
      resp.duration_free_left = WINK_QUOTA;
      resp.duration_free_used = 0;
      resp.local_generation = false;
      resp.limit_flag = 1;
      resp.limit_type = 1;
      resp.total_num = WINK_QUOTA;
      resp.free_num = WINK_QUOTA;
      resp.use_num = 0;
      resp.isCostEnough = true;
      return true;
    }

    if (lower.indexOf("func_valid_info") !== -1) {
      resp.result = true;
      resp.limit_flag = 1;
      resp.limit_type = 1;
      resp.total_num = WINK_QUOTA;
      resp.free_num = WINK_QUOTA;
      resp.use_num = 0;
      if (Array.isArray(resp.items)) {
        for (var v = 0; v < resp.items.length; v++) patchFreeCountItem(resp.items[v]);
      }
      return true;
    }

    if (/\/subscribe\/(?:.*func_limit|.*consume|rollback)/.test(lower)) {
      var i;
      var hasList = false;
      if (Array.isArray(resp.items)) {
        if (resp.items.length === 0) resp.items.push({});
        for (i = 0; i < resp.items.length; i++) patchFreeCountItem(resp.items[i]);
        hasList = true;
      }
      if (Array.isArray(resp.item_list)) {
        if (resp.item_list.length === 0) resp.item_list.push({});
        for (i = 0; i < resp.item_list.length; i++) patchConsumeItem(resp.item_list[i], i);
        hasList = true;
      }
      if (!hasList) {
        patchFreeCountItem(resp);
      }
      resp.errorCode = 0;
      if (resp.error_code !== undefined) resp.error_code = 0;
      return true;
    }

    if (lower.indexOf("/meitu_ai/valid") !== -1) {
      resp.valid = 1;
      resp.is_vip = true;
      resp.have_permission = true;
      if (isObject(resp.func)) {
        resp.func.time_range = "forever";
        resp.func.total_num = WINK_QUOTA;
        resp.func.vip_total_num = WINK_QUOTA;
        resp.func.free_num = WINK_QUOTA;
        resp.func.left_num = WINK_QUOTA;
      }
      return true;
    }

    return false;
  }

  function processPayload(json, url, app) {
    if (!json || typeof json !== "object" || Array.isArray(json)) return false;
    if (isErrorEnvelope(json)) return false;

    var full = String(url || "");
    var path = full.split("?")[0].split("#")[0];
    var lower = path.toLowerCase();

    /* Vesdk uses { meta, response } or { data }. */
    if (lower.indexOf("/subscribe/") !== -1 || lower.indexOf("/meitu_ai/valid") !== -1) {
      return applyWinkVesdk(json, lower);
    }

    /* Contract endpoint may return data as an array. */
    if (lower.indexOf("/contract/sub/get_valid_contract") !== -1 ||
        lower.indexOf("/contract/sub/get_all_valid_contract") !== -1) {
      if (json.data === undefined || json.data === null) return false;
      return applyWinkContract(json.data);
    }

    /* Every remaining handler needs a data object; if missing, pass through. */
    if (!isObject(json.data)) return false;

    if (lower.indexOf("user_rights_consume.json") !== -1) {
      json.data.consume_result = true;
      return true;
    }

    if (lower.indexOf("user_rights.json") !== -1) {
      var cutout = isObject(json.data.cutout) ? json.data.cutout : {};
      cutout.num_left = CUTOUT_COUNT;
      json.data.cutout = cutout;
      return true;
    }

    if (lower.indexOf("/home/home.json") !== -1) {
      delete json.data.banner;
      return true;
    }

    if (lower.indexOf("/vip/prompt/query.json") !== -1) {
      json.data = applyPromptQuery(json.data);
      return true;
    }

    if (lower.indexOf("/vip/vip_show.json") !== -1) {
      json.data = applyVipShow(json.data);
      return true;
    }

    if (lower.indexOf("/vip/new_sub_detail.json") !== -1) {
      json.data = applySubDetail(json.data);
      return true;
    }

    if (lower.indexOf("/vip/vip_navigation.json") !== -1) {
      json.data = applyNavigation(json.data);
      return true;
    }

    if (lower.indexOf("/center/user_info.json") !== -1) {
      json.data = applyCenterUserInfo(json.data, app);
      return true;
    }

    if (lower.indexOf("/user/info_by_entrance.json") !== -1 ||
        lower.indexOf("/v2/user/info_by_entrance.json") !== -1) {
      json.data = applyInfoByEntrance(json.data, app);
      return true;
    }

    if (lower.indexOf("/user/show.json") !== -1) {
      json.data = applyUserShow(json.data, app);
      return true;
    }

    if (lower.indexOf("rights_package.json") !== -1) {
      return applyWinkRightsPackage(json.data);
    }

    if (lower.indexOf("/v2/transaction/permission_check.json") !== -1) {
      applyWinkPermission(json.data);
      return true;
    }

    if (lower.indexOf("/v2/user/login_limit_check.json") !== -1) {
      json.data.is_limit = false;
      return true;
    }

    /* login_vip_check uses a token schema; never rewrite it. */
    if (lower.indexOf("login_vip_check") !== -1) return false;

    if (lower.indexOf("/v2/function/user/check.json") !== -1 ||
        lower.indexOf("/v2/function/user/consume.json") !== -1 ||
        lower.indexOf("/v2/function/strategy/free.json") !== -1 ||
        lower.indexOf("/v2/entrance/products_by_function.json") !== -1) {
      applyWinkQuotaData(json.data);
      return true;
    }

    if (lower.indexOf("/meidou/account/balance.json") !== -1 ||
        lower.indexOf("/virtual/account/balance.json") !== -1) {
      return applyWinkBalance(json.data);
    }

    /* Suppress purchase popups (only when data is present at known paths). */
    if (lower.indexOf("/v2/entrance/popup_config.json") !== -1 ||
        lower.indexOf("/v2/user/repeat_purchase_popup.json") !== -1 ||
        lower.indexOf("/v2/entrance/pop_ups.json") !== -1 ||
        lower.indexOf("/user_layer/vip_popup_product_brief.json") !== -1) {
      json.data = null;
      return true;
    }

    if (lower.indexOf("vip_info") !== -1) {
      json.data = buildVipInfo(json.data, app);
      return true;
    }

    return false;
  }

  (function main() {
    try {
      if (typeof $request === "undefined" || typeof $response === "undefined") {
        finish(null);
        return;
      }

      var status = $response.status !== undefined ? $response.status : $response.statusCode;
      if (status !== undefined && status !== null && Number(status) !== 200) {
        log("Status " + status + " is not 200. Pass through.");
        finish(null);
        return;
      }

      var url = $request.url || "";
      var ua = getHeader($request.headers, "User-Agent");
      var body = getBody();

      if (!body) {
        log("No text body. Pass through.");
        finish(null);
        return;
      }

      var json;
      try {
        json = JSON.parse(body);
      } catch (e) {
        log("Body is not JSON. Pass through.");
        finish(null);
        return;
      }

      var app = detectApp(url, ua);
      var changed = processPayload(json, url, app);

      if (!changed) {
        log("No rule matched. Pass through: " + url);
        finish(null);
        return;
      }

      log("Applied " + app + " SVIP: " + url);
      finish(JSON.stringify(json));
    } catch (e) {
      log("Error: " + (e && e.message ? e.message : e));
      finish(null);
    }
  })();
})();
