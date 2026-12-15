//! Common Chinese surnames (《百家姓》 single & compound surnames) and table header helpers
//! used by the builtin heuristic baseline detector.

/// 《百家姓》常见单姓 + 现代高频单姓（去重），用于强上下文（标签冒号、表格姓名列）人名识别。
pub const BAIJIAXING_SINGLE: &str = concat!(
    "赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜",
    "戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳酆鲍史唐",
    "费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄",
    "和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁",
    "杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍",
    "虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚",
    "程嵇邢滑裴陆荣翁荀羊於惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓",
    "牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙",
    "叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴郁胥能苍双",
    "闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍却璩桑桂濮牛寿通边扈燕冀郏浦尚农",
    "温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘",
    "匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空",
    "曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓公",
    // 现代常见简体/异体及高频补充姓氏
    "肖付闫覃涂牟岳芦丛麦冼邝区苟敬漆帅鄢谌粟闭商迟仝佟隋滕甄",
    "靳荆畅邸原官蹇黎练麦农欧阳庞漆祁乔邱曲全冉饶任荣茹阮桑沙尚邵佘申沈盛施石时史",
    "舒帅双水司松苏隋孙索谭汤唐陶滕田佟童涂屠万汪王危韦卫魏温文闻翁巫邬吴伍武",
    "奚习夏鲜咸冼相向肖萧谢辛邢幸熊徐许旭宣薛荀严颜阎晏燕杨阳尧姚叶伊易殷阴尹印应雍尤游于余俞虞禹郁喻元袁岳云臧曾查翟詹湛张章招赵折甄郑支钟仲周朱诸竺祝庄卓宗邹祖左"
);

/// 常见中文复姓（按常用程度排列）。
pub const COMPOUND_SURNAMES: &[&str] = &[
    "欧阳", "司马", "诸葛", "上官", "皇甫", "慕容", "端木", "东方", "独孤", "南宫",
    "夏侯", "公孙", "宇文", "长孙", "司徒", "司空", "令狐", "轩辕", "百里", "呼延",
    "西门", "东郭", "南门", "公羊", "赫连", "澹台", "太史", "闻人", "尉迟", "宗政",
    "濮阳", "申屠", "钟离", "鲜于", "拓跋", "仲孙", "左丘", "谷梁", "公冶", "太叔",
    "司寇", "巫马", "公西", "公良", "乐正", "第五", "段干", "百里", "羊舌", "微生",
    "南荣", "东里", "东宫", "仲长", "即墨", "单于", "万俟",
];

/// 表格姓名列中常见的非人名占位词或通用表头/状态词，避免误脱敏。
const NON_PERSON_CELL_WORDS: &[&str] = &[
    "姓名", "名字", "名称", "测试", "示例", "样例", "未知", "暂无", "空缺", "待定",
    "正常", "异常", "特殊", "临时", "备注", "合计", "小计", "总计", "汇总", "统计",
    "人员", "员工", "职员", "客户", "用户", "成员", "联系人", "负责人", "经办人",
    "部门", "公司", "单位", "机构", "团队", "小组", "项目", "职务", "职位", "岗位",
    "经理", "主任", "部长", "总监", "主管", "院长", "局长", "处长", "科长", "书记",
    "技术部", "市场部", "财务部", "人事部", "行政部", "研发部", "产品部", "运营部",
    "销售部", "法务部", "客服部", "综合部", "办公室", "新员工", "老员工", "实习生",
];

/// Everyday words that start with a surname character (shared with `suspects.rs`).
pub const NOT_NAMES: &[&str] = &[
    "高级", "高层", "高中", "高校", "高管", "金融", "金属", "金牌", "石化", "石油", "方案", "方面",
    "程序", "江苏", "江西", "武汉", "黄金", "林业", "许可", "许多", "陆运", "任课", "任何", "何人",
    "周边", "方法", "曾经", "余温", "周期", "周末", "严格", "白皮书", "段落", "马上", "万一", "余下",
    "田间", "于是", "向导", "高等", "钱包", "龙头",
];

fn is_han(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

/// Checks whether a standalone token (such as a table cell in a "姓名" column) looks like
/// a Chinese personal name starting with a 《百家姓》 single or compound surname.
pub fn is_baijiaxing_person_name(raw: &str) -> bool {
    let s = raw.trim();
    let char_count = s.chars().count();
    if !(2..=4).contains(&char_count) || !s.chars().all(is_han) {
        return false;
    }
    if NON_PERSON_CELL_WORDS.contains(&s) || NOT_NAMES.contains(&s) {
        return false;
    }
    // Compound surname + 1..=2 given name chars (total 3..=4 chars)
    if (3..=4).contains(&char_count)
        && COMPOUND_SURNAMES.iter().any(|cs| s.starts_with(cs))
    {
        return true;
    }
    // Single surname + 1..=2 given name chars (total 2..=3 chars)
    if (2..=3).contains(&char_count) {
        if let Some(first) = s.chars().next() {
            return BAIJIAXING_SINGLE.contains(first);
        }
    }
    false
}

/// Exact or suffix match for spreadsheet/table headers that represent a person name column.
pub fn is_person_column_header(raw: &str) -> bool {
    let header = raw
        .trim()
        .trim_matches(|c: char| matches!(c, '*' | ':' | '：' | ' ' | '\t' | '（' | '）' | '(' | ')'));
    if header.is_empty() || header.chars().count() > 10 {
        return false;
    }
    const EXACT_HEADERS: &[&str] = &[
        "姓名", "名字", "人名", "联系人", "负责人", "经办人", "签发人", "审核人",
        "汇报人", "主讲人", "参会人", "参会人员", "对接人", "审批人", "拟稿人",
        "收件人", "寄件人", "发件人", "持卡人", "开户人", "户名", "收款人", "付款人",
        "申请人", "报销人", "借款人", "担保人", "见证人", "法定代表人", "法人代表",
        "投保人", "被保险人", "受益人", "驾驶员", "车主", "业务员", "销售员", "销售代表",
        "客户经理", "项目经理", "项目负责人", "部门负责人", "填报人", "制表人", "复核人",
    ];
    if EXACT_HEADERS.contains(&header) {
        return true;
    }
    // E.g. "员工姓名", "客户姓名", "学生姓名", "家长姓名", "成员姓名", "甲方联系人"
    header.ends_with("姓名") || header.ends_with("联系人") || header.ends_with("负责人")
}
