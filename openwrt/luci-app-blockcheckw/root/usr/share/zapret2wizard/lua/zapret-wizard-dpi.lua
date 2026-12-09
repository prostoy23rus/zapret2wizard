-- Zapret2Wizard Custom DPI Engine (Stage 1 + Stage 2)
-- Compatible with Lua 5.1 / LuaJIT / Lua 5.4 (no '//' or '&'/'|' operators).
-- Safe for all OpenWrt targets: preserves TCP stream length and real TLS bytes.

WIZ_RU_SNI_POOL = {
	"vk.com",
	"gosuslugi.ru",
	"sberbank.ru",
	"yandex.ru",
	"ozon.ru",
	"wildberries.ru",
	"avito.ru",
	"mail.ru",
	"tbank.ru",
	"rzd.ru",
	"nalog.gov.ru",
	"mos.ru",
	"rutube.ru",
	"kinopoisk.ru",
	"dzen.ru",
	"t2.ru",
}

WIZ_POLY_STATE = WIZ_POLY_STATE or { order = {}, map = {} }

local function wiz_clamp(v, lo, hi, def)
	local n = tonumber(v)
	if not n then return def end
	n = math.floor(n)
	if n < lo then return lo end
	if n > hi then return hi end
	return n
end

local function wiz_opts_orig(desync)
	return {
		rawsend = rawsend_opts_base(desync),
		reconstruct = {},
		ipfrag = {},
		ipid = desync.arg,
		fooling = { tcp_ts_up = desync.arg.tcp_ts_up },
	}
end

local function wiz_has_fooling(arg)
	if not arg then return false end
	return (arg.badsum ~= nil and arg.badsum ~= false)
		or (arg.tcp_md5 ~= nil and arg.tcp_md5 ~= false)
		or (arg.tcp_ts ~= nil and arg.tcp_ts ~= false)
		or (arg.tcp_seq ~= nil and arg.tcp_seq ~= false)
		or (arg.tcp_ack ~= nil and arg.tcp_ack ~= false)
		or (arg.tcp_flags_set ~= nil)
		or (arg.tcp_flags_unset ~= nil)
		or (arg.ip_ttl ~= nil)
		or (arg.ip6_ttl ~= nil)
		or (arg.ip_autottl ~= nil)
		or (arg.ip6_autottl ~= nil)
end

local function wiz_opts_fake(desync)
	return {
		rawsend = rawsend_opts(desync),
		reconstruct = reconstruct_opts(desync),
		ipfrag = {},
		ipid = desync.arg,
		fooling = desync.arg,
	}
end

local function wiz_pick_host(desync, seed)
	if desync and desync.arg and desync.arg.host and desync.arg.host ~= "" then
		return desync.arg.host
	end
	local n = #WIZ_RU_SNI_POOL
	local idx = ((tonumber(seed) or math.random(1, n)) % n) + 1
	return WIZ_RU_SNI_POOL[idx]
end

local function wiz_lru_get(key)
	local st = WIZ_POLY_STATE.map[key]
	if st then return st end
	st = { branch = 0, hits = 0 }
	if #WIZ_POLY_STATE.order >= 256 then
		local oldest = table.remove(WIZ_POLY_STATE.order, 1)
		if oldest then WIZ_POLY_STATE.map[oldest] = nil end
	end
	table.insert(WIZ_POLY_STATE.order, key)
	WIZ_POLY_STATE.map[key] = st
	return st
end

local function wiz_shallow_copy_desync(desync, new_arg)
	local copy = {}
	for k, v in pairs(desync) do
		copy[k] = v
	end
	copy.arg = new_arg
	return copy
end

local function wiz_track_state(desync)
	if not desync.track then return nil end
	if type(desync.track.lua_state) ~= "table" then
		desync.track.lua_state = {}
	end
	return desync.track.lua_state
end

-- Global timer callback used by temporal_choke
function wizard_delayed_send(name, d)
	if d and d.dis then
		rawsend_dissect_ipfrag(d.dis, d.opts)
	end
end

-- 1. Temporal DPI Reassembly Choke (Stage 1)
-- Sends tail first so fast-path DPI faces an out-of-order hole, optionally injects
-- a fooled decoy, and releases the head after a bounded millisecond delay.
-- args: pos=<posmarker> (def "midsld"), delay=<5..80> (def 22), decoy=<0|1>, host, nodrop
function temporal_choke(ctx, desync)
	if not desync.dis.tcp then
		if not desync.dis.icmp then instance_cutoff_shim(ctx, desync) end
		return
	end
	direction_cutoff_opposite(ctx, desync)
	local data = desync.reasm_data or desync.dis.payload
	if #data > 0 and direction_check(desync) and payload_check(desync) then
		if replay_first(desync) then
			local spos = desync.arg.pos or "midsld"
			local split_pos = resolve_pos(data, desync.l7payload, spos)
			if not split_pos or split_pos <= 1 or split_pos > #data then
				split_pos = math.floor(#data / 2) + 1
			end
			if split_pos > 1 and split_pos <= #data then
				local opts_orig = wiz_opts_orig(desync)
				local opts_fake = wiz_opts_fake(desync)
				local head = string.sub(data, 1, split_pos - 1)
				local tail = string.sub(data, split_pos)
				local delay_ms = wiz_clamp(desync.arg.delay, 5, 80, 22)

				if b_debug then
					DLOG("temporal_choke: split=" .. (split_pos - 1) .. " delay=" .. delay_ms .. "ms len=" .. #data)
				end

				if not rawsend_payload_segmented(desync, tail, split_pos - 1, opts_orig) then
					return VERDICT_PASS
				end

				if tostring(desync.arg.decoy or "0") == "1" and wiz_has_fooling(desync.arg) then
					local decoy_host = wiz_pick_host(desync, (desync.dis.tcp.th_sport or 1) + #data)
					local decoy
					if #head >= 12 then
						decoy = head:sub(1, 5) .. genhost(#head - 5, decoy_host)
					else
						decoy = string.rep("\x00", #head)
					end
					if #decoy == #head then
						rawsend_payload_segmented(desync, decoy, 0, opts_fake)
					end
				end

				local timer_ok = false
				if type(timer_set) == "function" and #head <= 1400 then
					local head_dis = deepcopy(desync.dis)
					head_dis.payload = head
					apply_ip_id(desync, head_dis, opts_orig.ipid, "none")
					local tname = desync_timer_name(desync) .. "_whead"
					timer_set(tname, "wizard_delayed_send", delay_ms, true, { dis = head_dis, opts = opts_orig })
					timer_ok = true
				end
				if not timer_ok then
					if not rawsend_payload_segmented(desync, head, 0, opts_orig) then
						return VERDICT_PASS
					end
				end

				replay_drop_set(desync)
				return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
			end
		end
		if replay_drop(desync) then
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
	end
end

-- 2. Shadow SNI Overlap (Stage 1)
-- Preserves full browser TLS 1.3 JA3/JA4 bytes in a fooled shadow segment carrying a
-- whitelisted RU SNI that overlaps the real SNI region (split in reverse order).
-- args: host, split=<posmarker> (def "midsld"), overlap=<4..64> (def 16), repeats=<1..4> (def 1), nodrop
function sni_shadow_overlap(ctx, desync)
	if not desync.dis.tcp then
		if not desync.dis.icmp then instance_cutoff_shim(ctx, desync) end
		return
	end
	direction_cutoff_opposite(ctx, desync)
	local data = desync.reasm_data or desync.dis.payload
	if #data > 0 and direction_check(desync) and payload_check(desync) then
		if replay_first(desync) then
			local hr = resolve_range(data, desync.l7payload, "host,endhost-1", true)
			if hr and hr[1] > 1 and hr[2] >= hr[1] and hr[2] <= #data then
				local h1, h2 = hr[1], hr[2]
				local opts_orig = wiz_opts_orig(desync)
				local opts_fake = wiz_opts_fake(desync)
				local ovl = wiz_clamp(desync.arg.overlap, 4, 64, 16)
				local rep = wiz_clamp(desync.arg.repeats, 1, 4, 1)
				local tail_end = math.min(#data, h2 + ovl)
				local decoy_host = wiz_pick_host(desync, (desync.dis.tcp.th_sport or 7) + h1)
				local fake_host = genhost(h2 - h1 + 1, decoy_host)
				local shadow = string.sub(data, 1, h1 - 1) .. fake_host .. string.sub(data, h2 + 1, tail_end)

				local mid = resolve_pos(data, desync.l7payload, desync.arg.split or "midsld")
				if not mid or mid <= h1 or mid > h2 then
					mid = math.floor((h1 + h2 + 1) / 2)
					if mid <= h1 then mid = h1 + 1 end
					if mid > h2 then mid = h2 end
				end

				if b_debug then
					DLOG("sni_shadow_overlap: host=" .. (h1 - 1) .. "-" .. (h2 - 1) .. " mid=" .. (mid - 1) .. " decoy=" .. decoy_host)
				end

				for _ = 1, rep do
					if not rawsend_payload_segmented(desync, shadow, 0, opts_fake) then
						return VERDICT_PASS
					end
				end

				if h2 < #data then
					if not rawsend_payload_segmented(desync, string.sub(data, h2 + 1), h2, opts_orig) then
						return VERDICT_PASS
					end
				end
				if mid <= h2 then
					if not rawsend_payload_segmented(desync, string.sub(data, mid, h2), mid - 1, opts_orig) then
						return VERDICT_PASS
					end
				end
				if not rawsend_payload_segmented(desync, string.sub(data, 1, mid - 1), 0, opts_orig) then
					return VERDICT_PASS
				end

				replay_drop_set(desync)
				return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
			end
		end
		if replay_drop(desync) then
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
	end
end

-- 3. Post-Handshake Data-Phase Shield (Stage 1)
-- Applies tiny wsize before ClientHello (unless wsize=0), lets ClientHello flow to the
-- handshake strategy, then splits only the first N post-handshake packets and detaches
-- cleanly so bulk throughput is unaffected.
-- args: wsize (def 1), scale (def 6), data_pkts=<1..10> (def 4), split=<1..32> (def 2), decoy=<0|1> (def 1), nodrop
function data_phase_shield(ctx, desync)
	if not desync.dis.tcp then
		if not desync.dis.icmp then instance_cutoff_shim(ctx, desync) end
		return
	end
	direction_cutoff_opposite(ctx, desync)
	if not direction_check(desync) then return end

	local st = wiz_track_state(desync)
	local ch_seen = st and st.wiz_ch_seen or false
	local verdict = VERDICT_PASS

	local wsize_val = tonumber(desync.arg.wsize)
	if wsize_val == nil then wsize_val = 1 end
	local scale_val = wiz_clamp(desync.arg.scale, 0, 14, 6)
	if not ch_seen and wsize_val > 0 and type(wsize_rewrite) == "function" then
		if wsize_rewrite(desync.dis, { wsize = wsize_val, scale = scale_val }) then
			verdict = VERDICT_MODIFY
		end
	end

	if desync.l7payload == "tls_client_hello" then
		if st then st.wiz_ch_seen = true end
		return verdict
	end

	if not ch_seen then
		return verdict
	end

	local max_pkts = wiz_clamp(desync.arg.data_pkts, 1, 10, 4)
	local split_n = wiz_clamp(desync.arg.split, 1, 32, 2)
	local cnt = (st and st.wiz_dp_cnt or 0)

	local data = desync.dis.payload or ""
	if #data == 0 or desync.l7payload == "empty" then
		return verdict
	end

	cnt = cnt + 1
	if st then st.wiz_dp_cnt = cnt end
	if cnt > max_pkts then
		if b_debug then DLOG("data_phase_shield: cutoff after " .. max_pkts .. " data packets") end
		instance_cutoff_shim(ctx, desync)
		return verdict
	end

	if #data >= split_n + 2 then
		local opts_orig = wiz_opts_orig(desync)
		local opts_fake = wiz_opts_fake(desync)
		if tostring(desync.arg.decoy or "1") == "1" and wiz_has_fooling(desync.arg) then
			rawsend_payload_segmented(desync, string.rep("\x17", split_n), 0, opts_fake)
		end
		if rawsend_payload_segmented(desync, string.sub(data, 1, split_n), 0, opts_orig)
			and rawsend_payload_segmented(desync, string.sub(data, split_n + 1), split_n, opts_orig) then
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
	end
	return verdict
end

-- 4. TLS Record-Layer Framing Desync (Stage 2 - zero stream length drift)
-- Injects fooled TLS framing decoys (AppData / CCS / bogus Handshake record) at byte 0
-- while splitting untouched real ClientHello bytes at record-header + SNI boundaries.
-- args: style=<appdata|ccs|splitrec> (def "appdata"), order=<rev|fwd> (def "rev"), pos (def "5,midsld"), repeats=<1..4>, host, nodrop
function tls_rec_poison(ctx, desync)
	if not desync.dis.tcp then
		if not desync.dis.icmp then instance_cutoff_shim(ctx, desync) end
		return
	end
	direction_cutoff_opposite(ctx, desync)
	local data = desync.reasm_data or desync.dis.payload
	if #data > 0 and direction_check(desync) and payload_check(desync) then
		if replay_first(desync) then
			if #data >= 10 and string.byte(data, 1) == 0x16 then
				local opts_orig = wiz_opts_orig(desync)
				local opts_fake = wiz_opts_fake(desync)
				local style = tostring(desync.arg.style or "appdata")
				local order = tostring(desync.arg.order or "rev")
				local rep = wiz_clamp(desync.arg.repeats, 1, 4, 1)
				local decoy_len = math.min(#data, (style == "splitrec") and 96 or 64)
				local decoy
				if style == "ccs" then
					local hdr = "\x14\x03\x03\x00\x01\x01\x17\x03\x03\x40\x00"
					decoy = hdr .. string.rep("\xa5", math.max(0, decoy_len - #hdr))
				elseif style == "splitrec" then
					local host = wiz_pick_host(desync, (desync.dis.tcp.th_sport or 3) + #data)
					local hdr = "\x16\x03\x01\x00\x04\x01\x00\x00\x00\x16\x03\x01\x00\x20"
					local body_len = math.max(8, decoy_len - #hdr)
					decoy = hdr .. genhost(body_len, host)
				else
					local hdr = "\x17\x03\x03\x40\x00"
					decoy = hdr .. string.rep("\x5a", math.max(0, decoy_len - #hdr))
				end
				decoy = string.sub(decoy, 1, decoy_len)

				local spos = desync.arg.pos or "5,midsld"
				local pos = resolve_multi_pos(data, desync.l7payload, spos)
				delete_pos_1(pos)
				-- Ensure a split right after the 5-byte TLS record header (at 1-based byte 6).
				local has_rec_split = false
				for _, p in ipairs(pos) do
					if p == 6 then has_rec_split = true break end
				end
				if not has_rec_split and #data > 6 then
					table.insert(pos, 6)
					table.sort(pos)
				end
				if #pos == 0 then
					pos = { math.min(6, #data) }
				end

				if b_debug then
					DLOG("tls_rec_poison: style=" .. style .. " order=" .. order .. " splits=" .. table.concat(pos, ","))
				end

				for _ = 1, rep do
					if not rawsend_payload_segmented(desync, decoy, 0, opts_fake) then
						return VERDICT_PASS
					end
				end

				if order == "fwd" then
					for i = 0, #pos do
						local p1 = pos[i] or 1
						local p2 = (i < #pos) and (pos[i + 1] - 1) or #data
						if p1 <= p2 then
							if not rawsend_payload_segmented(desync, string.sub(data, p1, p2), p1 - 1, opts_orig) then
								return VERDICT_PASS
							end
						end
					end
				else
					for i = #pos, 0, -1 do
						local p1 = pos[i] or 1
						local p2 = (i < #pos) and (pos[i + 1] - 1) or #data
						if p1 <= p2 then
							if not rawsend_payload_segmented(desync, string.sub(data, p1, p2), p1 - 1, opts_orig) then
								return VERDICT_PASS
							end
						end
					end
				end

				replay_drop_set(desync)
				return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
			end
		end
		if replay_drop(desync) then
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
	end
end

-- 5. Per-Flow Polymorphic Rotor (Stage 1 + Stage 2)
-- Mutates technique, white SNI, split offset, and timing per connection and rotates
-- immediately on TCP retransmission to defeat adaptive ISP/TSPU classifiers.
-- args: mode=<mix|stealth|aggressive> (def "mix"), delay_max=<0..50> (def 24), nodrop
function poly_rotor(ctx, desync)
	if not desync.dis.tcp then
		if not desync.dis.icmp then instance_cutoff_shim(ctx, desync) end
		return
	end
	direction_cutoff_opposite(ctx, desync)
	local data = desync.reasm_data or desync.dis.payload
	if #data > 0 and direction_check(desync) and payload_check(desync) then
		local key = host_or_ip(desync) or "default"
		local pst = wiz_lru_get(key)
		if type(is_retransmission) == "function" and is_retransmission(desync) then
			pst.branch = (pst.branch + 1) % 4
		end
		if replay_first(desync) then
			pst.hits = pst.hits + 1
			local flow_st = wiz_track_state(desync)
			if not (flow_st and flow_st.wiz_poly_br ~= nil) then
				local seed = ((desync.dis.tcp.th_sport or 17) + pst.hits + math.random(1, 997))
				local br = (pst.branch + (seed % 2)) % 4
				if flow_st then
					flow_st.wiz_poly_br = br
					flow_st.wiz_poly_seed = seed
				end
				pst.last_br = br
			end
			local br = flow_st and flow_st.wiz_poly_br or pst.last_br or 0
			local seed = flow_st and flow_st.wiz_poly_seed or pst.hits
			local mode = tostring(desync.arg.mode or "mix")
			local rep = (mode == "aggressive") and 2 or 1
			local delay_max = wiz_clamp(desync.arg.delay_max, 0, 50, 24)
			local host = wiz_pick_host(desync, seed)
			local jit = (seed % 5) - 2
			local pos_expr = (jit == 0) and "midsld" or ((jit > 0) and ("midsld+" .. jit) or ("midsld" .. jit))

			local sub_arg = {}
			for k, v in pairs(desync.arg) do
				sub_arg[k] = v
			end
			sub_arg.host = host
			sub_arg.repeats = rep

			if br == 0 then
				sub_arg.style = ((seed % 2) == 0) and "appdata" or "ccs"
				sub_arg.order = "rev"
				sub_arg.pos = "5," .. pos_expr
				return tls_rec_poison(ctx, wiz_shallow_copy_desync(desync, sub_arg))
			elseif br == 1 then
				sub_arg.split = pos_expr
				sub_arg.overlap = 12 + (seed % 17)
				return sni_shadow_overlap(ctx, wiz_shallow_copy_desync(desync, sub_arg))
			elseif br == 2 then
				if delay_max >= 8 then
					sub_arg.delay = 8 + (seed % (delay_max - 7))
					sub_arg.pos = pos_expr
					sub_arg.decoy = (mode == "stealth") and "0" or "1"
					return temporal_choke(ctx, wiz_shallow_copy_desync(desync, sub_arg))
				end
				sub_arg.pos = "1," .. pos_expr
				return multidisorder(ctx, wiz_shallow_copy_desync(desync, sub_arg))
			else
				sub_arg.pos = "1," .. pos_expr
				sub_arg.seqovl = tostring(1 + (seed % 2))
				return multidisorder(ctx, wiz_shallow_copy_desync(desync, sub_arg))
			end
		end
		if replay_drop(desync) then
			return desync.arg.nodrop and VERDICT_PASS or VERDICT_DROP
		end
	end
end
