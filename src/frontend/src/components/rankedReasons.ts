import type { RankedReason } from "../api/ranked";

export const REASONS: Record<RankedReason, string> = {
  safe_first: "พิกต้นได้ แพ้ทางน้อย",
  comfort_pool: "ฮีโร่ถนัดที่เข้าแผน",
  counter_enemy: "แก้ทาง {0}",
  survives_lane: "ยืนเลนสู้ {0} ได้ดี",
  anti_phys_burst: "กันเบิร์สกายภาพ {0}",
  anti_cc: "ช่วยกัน CC จาก {0}",
  combo_ally: "คอมโบกับ {0}",
  comp_magic: "เติมดาเมจเวทให้ทีม",
  comp_physical: "เติมดาเมจกายภาพให้ทีม",
  comp_frontline: "ช่วยเปิดไฟต์ให้ทีม",
  anti_threat: "เล่นรับมือตัวล้วงได้",
  fits_position: "เหมาะกับตำแหน่งนี้",
};
