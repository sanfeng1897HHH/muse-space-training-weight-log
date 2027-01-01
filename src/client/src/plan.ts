// 三个月训练计划 —— 用户提供的计划原文
// 第1月 基础适应 / 第2月 渐进负荷 / 第3月 强度巩固
export type DayKey = "mon" | "tue" | "wed" | "thu" | "fri";
export type MonthNum = 1 | 2 | 3;

export interface Exercise {
  name: string;
  target: string; // 计划组次，如 4×12
  sets: number;
  reps: string;
  dumbbell: boolean; // 需要标单只/总重
  bodyweight: boolean; // 自重动作，重量可空
}

export interface PlanDay {
  key: DayKey;
  label: string; // 周一
  title: string; // 下肢推+核心
  exercises: Exercise[];
}

export interface PlanMonth {
  month: MonthNum;
  label: string; // 第1月
  name: string; // 基础适应
  days: PlanDay[];
}

const ex = (
  name: string,
  sets: number,
  reps: string,
  opts: { dumbbell?: boolean; bodyweight?: boolean } = {},
): Exercise => ({
  name,
  sets,
  reps,
  target: `${sets}×${reps}`,
  dumbbell: opts.dumbbell ?? name.includes("哑铃"),
  bodyweight: opts.bodyweight ?? false,
});

const wed = (): PlanDay => ({
  key: "wed",
  label: "周三",
  title: "全身燃脂 35 分钟",
  exercises: [],
});

export const MONTHS: PlanMonth[] = [
  {
    month: 1,
    label: "第1月",
    name: "基础适应",
    days: [
      {
        key: "mon",
        label: "周一",
        title: "下肢推 + 核心",
        exercises: [
          ex("高脚杯深蹲", 4, "12", { dumbbell: true }),
          ex("腿举机", 4, "12"),
          ex("坐姿腿屈伸", 3, "15"),
          ex("哑铃罗马尼亚硬拉", 4, "10"),
          ex("平板支撑", 3, "30s", { bodyweight: true }),
          ex("坐姿提踵", 3, "20"),
        ],
      },
      {
        key: "tue",
        label: "周二",
        title: "上肢水平推拉 + 手臂",
        exercises: [
          ex("史密斯机卧推", 4, "10"),
          ex("坐姿器械划船", 4, "12"),
          ex("固定器械推胸", 4, "12"),
          ex("高位下拉宽握", 4, "12"),
          ex("哑铃弯举", 3, "12"),
          ex("绳索下压", 3, "15"),
        ],
      },
      wed(),
      {
        key: "thu",
        label: "周四",
        title: "下肢垂直推 + 核心",
        exercises: [
          ex("器械倒蹬", 4, "12"),
          ex("哑铃分腿蹲", 3, "10/腿"),
          ex("坐姿腿弯举", 4, "15"),
          ex("站姿提踵", 4, "15"),
          ex("鸟狗式", 3, "12/侧", { bodyweight: true }),
          ex("死虫式", 3, "12/侧", { bodyweight: true }),
        ],
      },
      {
        key: "fri",
        label: "周五",
        title: "上肢垂直推拉 + 肩",
        exercises: [
          ex("坐姿哑铃肩推", 4, "10"),
          ex("高位下拉对握/反握", 4, "12"),
          ex("哑铃侧平举", 3, "15"),
          ex("哑铃俯身飞鸟", 3, "15"),
          ex("器械反向飞鸟", 3, "15"),
          ex("悬垂举腿/仰卧抬腿", 3, "12", { bodyweight: true }),
        ],
      },
    ],
  },
  {
    month: 2,
    label: "第2月",
    name: "渐进负荷",
    days: [
      {
        key: "mon",
        label: "周一",
        title: "下肢推 + 拉",
        exercises: [
          ex("杠铃深蹲", 5, "8"),
          ex("杠铃罗马尼亚硬拉", 4, "8"),
          ex("腿举机", 4, "10"),
          ex("保加利亚分腿蹲", 3, "10/腿", { dumbbell: true }),
          ex("站姿提踵", 4, "20"),
          ex("龙旗预备/反向卷腹", 3, "10", { bodyweight: true }),
        ],
      },
      {
        key: "tue",
        label: "周二",
        title: "上肢水平推拉",
        exercises: [
          ex("哑铃卧推", 4, "8"),
          ex("杠铃划船", 4, "8"),
          ex("上斜哑铃卧推", 4, "10"),
          ex("坐姿器械划船V把", 4, "10"),
          ex("锤式弯举", 3, "10", { dumbbell: true }),
          ex("双杠臂屈伸辅助/弹力带", 3, "8", { bodyweight: true }),
        ],
      },
      wed(),
      {
        key: "thu",
        label: "周四",
        title: "下肢垂直推 + 臀",
        exercises: [
          ex("高脚杯深蹲加重", 5, "8", { dumbbell: true }),
          ex("杠铃臀推", 4, "12"),
          ex("器械腿弯举", 4, "12"),
          ex("弓箭步行走", 3, "12步/腿", { dumbbell: true }),
          ex("坐姿提踵", 4, "15"),
          ex("侧平板支撑", 3, "30s/侧", { bodyweight: true }),
        ],
      },
      {
        key: "fri",
        label: "周五",
        title: "上肢垂直推拉 + 肩",
        exercises: [
          ex("坐姿杠铃肩推", 4, "8"),
          ex("引体向上辅助/弹力带", 4, "5", { bodyweight: true }),
          ex("哑铃侧平举加重", 3, "12"),
          ex("面拉", 4, "15"),
          ex("俯身哑铃飞鸟", 3, "12"),
          ex("悬垂举腿", 3, "12", { bodyweight: true }),
        ],
      },
    ],
  },
  {
    month: 3,
    label: "第3月",
    name: "强度巩固",
    days: [
      {
        key: "mon",
        label: "周一",
        title: "下肢综合",
        exercises: [
          ex("杠铃深蹲", 5, "6"),
          ex("杠铃传统硬拉", 4, "5"),
          ex("腿举机单腿交替", 4, "8/腿"),
          ex("保加利亚分腿蹲负重", 3, "8/腿", { dumbbell: true }),
          ex("站姿提踵大重量", 4, "12"),
          ex("健腹轮跪姿", 3, "8", { bodyweight: true }),
        ],
      },
      {
        key: "tue",
        label: "周二",
        title: "上肢推拉结合",
        exercises: [
          ex("哑铃卧推大重量", 5, "6"),
          ex("引体向上负重/辅助", 4, "6", { bodyweight: true }),
          ex("上斜杠铃卧推", 4, "8"),
          ex("T杠划船", 4, "8"),
          ex("双杠臂屈伸负重/自重", 3, "8", { bodyweight: true }),
          ex("杠铃弯举", 3, "8"),
        ],
      },
      wed(),
      {
        key: "thu",
        label: "周四",
        title: "下肢髋主导",
        exercises: [
          ex("罗马尼亚硬拉加重", 5, "6"),
          ex("杠铃臀推加重", 5, "8"),
          ex("器械腿弯举离心", 4, "8"),
          ex("哑铃分腿蹲", 3, "10/腿"),
          ex("坐姿提踵单腿", 4, "12/腿"),
          ex("反向举腿", 3, "15", { bodyweight: true }),
        ],
      },
      {
        key: "fri",
        label: "周五",
        title: "肩背容量日",
        exercises: [
          ex("坐姿哑铃肩推", 5, "8"),
          ex("高位下拉宽握", 4, "10"),
          ex("哑铃侧平举超级组", 4, "12+12"),
          ex("俯身哑铃飞鸟", 4, "12"),
          ex("面拉", 4, "15"),
          ex("农夫行走", 3, "30s", { dumbbell: true }),
        ],
      },
    ],
  },
];

export const monthOf = (month: number): PlanMonth =>
  MONTHS.find((m) => m.month === month) ?? (MONTHS[0] as PlanMonth);

export const dayOf = (month: number, key: DayKey): PlanDay => {
  const days = monthOf(month).days;
  return days.find((d) => d.key === key) ?? (days[0] as PlanDay);
};
