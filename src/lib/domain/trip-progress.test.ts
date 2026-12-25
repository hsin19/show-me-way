import {
    describe,
    expect,
    it,
} from "vite-plus/test";
import {
    serializeToYaml,
    validateYaml,
} from "./trip";
import {
    carryPersonalProgress,
    serializeSharedYaml,
    sharedYamlFingerprint,
    stripPersonalProgress,
} from "./trip-progress";

const BASE_YAML = `trip:
  name: 東京自由行
  id: t-tokyo
  hotels:
    - start: '2026-05-01'
      end: '2026-05-02'
      title: 新宿飯店
      status: done
days:
  - date: '2026-05-01'
    title: 抵達
    timeline:
      - time: '10:00'
        title: 抵達機場
        type: booked
        status: done
      - time: '14:00'
        title: 搭電車
        type: standard
        status: skipped
      - time: '18:00'
        title: 搭電車
        type: standard
todo:
  - text: 買網卡
    checked: true
  - text: 換日幣
packing:
  - text: 護照
    checked: true
  - text: 充電器
`;

describe("trip-progress", () => {
    it("strips checklist checked flags and event and hotel statuses without mutating the input", () => {
        const data = validateYaml(BASE_YAML);
        const stripped = stripPersonalProgress(data);

        expect(stripped.todo[0]?.checked).toBeUndefined();
        expect(stripped.packing[0]?.checked).toBeUndefined();
        expect(stripped.days[0]?.timeline[0]?.status).toBeUndefined();
        expect(stripped.days[0]?.timeline[1]?.status).toBeUndefined();
        expect(stripped.trip.hotels[0]?.status).toBeUndefined();
        // Original untouched
        expect(data.todo[0]?.checked).toBe(true);
        expect(data.days[0]?.timeline[0]?.status).toBe("done");
        expect(data.trip.hotels[0]?.status).toBe("done");

        const sharedYaml = serializeSharedYaml(data);
        expect(sharedYaml).not.toContain("checked:");
        expect(sharedYaml).not.toContain("status:");
    });

    it("produces the same sharedYamlFingerprint regardless of checklist ticks or event check-ins", () => {
        const ticked = serializeToYaml(validateYaml(BASE_YAML));
        const clean = serializeSharedYaml(validateYaml(BASE_YAML));
        const changedEvent = clean.replace("抵達機場", "抵達成田機場");

        expect(sharedYamlFingerprint(ticked)).toBe(sharedYamlFingerprint(clean));
        expect(sharedYamlFingerprint(changedEvent)).not.toBe(sharedYamlFingerprint(clean));
    });

    it("carries local checklist ticks and event check-ins onto an incoming update", () => {
        const local = validateYaml(BASE_YAML);
        const incoming = validateYaml(`trip:
  name: 東京自由行（更新）
  id: t-tokyo
  hotels:
    - start: '2026-05-01'
      end: '2026-05-02'
      title: 新宿飯店
days:
  - date: '2026-05-01'
    title: 抵達東京
    timeline:
      - time: '10:30'
        title: 抵達機場
        type: booked
      - time: '14:30'
        title: 搭電車
        type: standard
      - time: '18:30'
        title: 搭電車
        type: standard
      - time: '20:00'
        title: 吃拉麵
        type: must-go
todo:
  - text: 買網卡
  - text: 換日幣
    checked: true
  - text: 預約新幹線
packing:
  - text: 護照
  - text: 行動電源
`);

        const merged = carryPersonalProgress(local, incoming);

        // Matched items keep local's checked state — including local unchecked overriding incoming checked
        expect(merged.todo[0]?.checked).toBe(true);
        expect(merged.todo[1]?.checked).toBeUndefined();
        // New item from sender stays unchecked
        expect(merged.todo[2]?.checked).toBeUndefined();
        expect(merged.packing[0]?.checked).toBe(true);
        expect(merged.packing[1]?.checked).toBeUndefined();

        // Matched events keep local's status even when time moved, preserving FIFO order for duplicate titles
        expect(merged.days[0]?.timeline[0]?.status).toBe("done");
        expect(merged.days[0]?.timeline[1]?.status).toBe("skipped");
        expect(merged.days[0]?.timeline[2]?.status).toBeUndefined();
        expect(merged.days[0]?.timeline[3]?.status).toBeUndefined();
        expect(merged.trip.hotels[0]?.status).toBe("done");
    });
});
