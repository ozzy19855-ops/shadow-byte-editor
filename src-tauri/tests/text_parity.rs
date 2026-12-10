//! Rust animation port vs the TS samples, plus .ass compilation and a
//! libass render of the parity project.

use sbe_lib::model::{Easing, Project, TextKeyframe, TextPresetId, Transform};
use sbe_lib::text::{anim, ass, fonts_dir, render_frame, Raster};
use serde_json::Value;

const SAMPLES: &str = include_str!("fixtures/anim_samples.json");
const PROJECT: &str = include_str!("fixtures/text_project.json");

fn close(a: f64, b: &Value, what: &str) {
    let b = b.as_f64().unwrap_or_else(|| panic!("{what} missing"));
    assert!((a - b).abs() < 1e-9, "{what}: rust {a} vs ts {b}");
}

#[test]
fn rust_evaluation_matches_typescript() {
    let s: Value = serde_json::from_str(SAMPLES).unwrap();
    let text = "this is how every word pops on beat\nline two";
    for (name, id) in [
        ("none", TextPresetId::None),
        ("popOvershoot", TextPresetId::PopOvershoot),
        ("maskedSlideUp", TextPresetId::MaskedSlideUp),
        ("typewriterCrisp", TextPresetId::TypewriterCrisp),
        ("rgbSplitGlitch", TextPresetId::RgbSplitGlitch),
        ("wordHighlight", TextPresetId::WordHighlight),
        ("lowerThirdMinimal", TextPresetId::LowerThirdMinimal),
        ("impactSlam", TextPresetId::ImpactSlam),
        ("fadeTrack", TextPresetId::FadeTrack),
    ] {
        for row in s[name].as_array().unwrap() {
            let f = row["frame"].as_i64().unwrap();
            let st = anim::evaluate(&anim::AnimClip { preset: id, text, duration: 180, anim_in: 20, anim_out: 15 }, f, 60.0);
            let tag = |p: &str| format!("{name}@{f}.{p}");
            for (k, v) in [
                ("opacity", st.opacity), ("scale", st.scale), ("dx", st.dx), ("dy", st.dy), ("rotation", st.rotation),
                ("tracking", st.tracking), ("slide", st.slide), ("typed", st.typed), ("rgb", st.rgb), ("bar", st.bar),
                ("reveal", st.reveal), ("shake", st.shake), ("jx", st.jx), ("jy", st.jy),
            ] {
                close(v, &row[k], &tag(k));
            }
            assert_eq!(st.visible_chars as i64, row["visibleChars"].as_i64().unwrap(), "{}", tag("visibleChars"));
            assert_eq!(st.cursor_on, row["cursorOn"].as_bool().unwrap(), "{}", tag("cursorOn"));
            assert_eq!(st.active_word, row["activeWord"].as_i64().unwrap(), "{}", tag("activeWord"));
            assert_eq!(st.chunk, row["chunk"].as_i64().unwrap(), "{}", tag("chunk"));
        }
    }

    let keys: Vec<TextKeyframe> = vec![
        TextKeyframe { id: "a".into(), frame: 0, property: sbe_lib::model::KeyframeProperty::X, value: 0.2, easing: Easing::CubicBezier { x1: 0.42, y1: 0.0, x2: 0.58, y2: 1.0 } },
        TextKeyframe { id: "b".into(), frame: 60, property: sbe_lib::model::KeyframeProperty::X, value: 0.8, easing: Easing::Linear },
        TextKeyframe { id: "c".into(), frame: 30, property: sbe_lib::model::KeyframeProperty::Opacity, value: 1.0, easing: Easing::Hold },
        TextKeyframe { id: "d".into(), frame: 90, property: sbe_lib::model::KeyframeProperty::Opacity, value: 0.25, easing: Easing::Linear },
    ];
    let base = Transform { x: 0.5, y: 0.5, scale: 1.0, rotation: 0.0, opacity: 1.0 };
    for row in s["keyframes"].as_array().unwrap() {
        let f = row["frame"].as_i64().unwrap();
        let t = anim::transform_at(base, &keys, f);
        close(t.x, &row["x"], &format!("kf@{f}.x"));
        close(t.opacity, &row["opacity"], &format!("kf@{f}.opacity"));
    }

    let plan = anim::plan_words("Every single word here gets its moment on screen, right?", 240);
    let w = &s["words"];
    assert_eq!(serde_json::to_value(&plan.words).unwrap(), w["words"]);
    assert_eq!(serde_json::to_value(&plan.chunk_of).unwrap(), w["chunkOf"]);
    assert_eq!(serde_json::to_value(&plan.starts).unwrap(), w["starts"]);
    for (i, n) in [0i64, 1, 2, 7, 123456, 4000000].iter().enumerate() {
        close(anim::jitter(*n), &s["jitter"][i], "jitter");
    }
    for (i, x) in [0.1, 0.25, 0.5, 0.75, 0.9].iter().enumerate() {
        close(anim::ease(&Easing::CubicBezier { x1: 0.34, y1: 1.56, x2: 0.64, y2: 1.0 }, *x), &s["ease"][i], "ease");
    }
}

#[test]
fn compiles_events_that_merge_holds() {
    let p: Project = serde_json::from_str(PROJECT).unwrap();
    let script = ass::compile(&p, &Default::default());
    assert!(script.contains("PlayResX: 1920") && script.contains("PlayResY: 1080"));
    let pop: Vec<&str> = script.lines().filter(|l| l.contains(",clp_popOvershoot,")).collect();
    // Intro (11 frames at 60 fps) and outro (8 frames) are per-frame; the hold merges.
    assert!(pop.len() < 60, "too many events: {}", pop.len());
    assert!(pop.iter().any(|l| l.contains("\\fnInter ExtraBold") && l.contains("\\bord5")));
    let slide = script.lines().find(|l| l.contains(",clp_maskedSlideUp,")).unwrap();
    assert!(slide.contains("\\clip("), "{slide}");
    let words = script.lines().filter(|l| l.contains(",clp_wordHighlight,")).count();
    assert!(words >= 8, "word changes should create events: {words}");
    let typed = script.lines().find(|l| l.contains(",clp_typewriterCrisp,") && l.contains("\\fnJetBrains Mono")).unwrap();
    assert!(typed.contains("\u{258C}"), "{typed}");
    assert_eq!(ass::timestamp(3661.236), "1:01:01.24");
}

#[test]
fn libass_renders_the_parity_project() {
    let Some(tools) = sbe_lib::process::Tools::find() else { return };
    let p: Project = serde_json::from_str(PROJECT).unwrap();
    let out_dir = std::env::var("PARITY_OUT").map(std::path::PathBuf::from).unwrap_or_else(|_| std::env::temp_dir().join("sbe-parity"));
    std::fs::create_dir_all(&out_dir).unwrap();
    let ass_path = out_dir.join("parity.ass");
    std::fs::write(&ass_path, ass::compile(&p, &Default::default())).unwrap();
    let fonts = fonts_dir(None);
    let frames: Vec<i64> = std::env::var("PARITY_FRAMES").ok().map(|v| v.split(',').filter_map(|x| x.parse().ok()).collect()).unwrap_or_else(|| vec![90]);
    for f in frames {
        let png = out_dir.join(format!("ass-{f}.png"));
        render_frame(&tools.ffmpeg, &ass_path, &fonts, Raster { width: 1920, height: 1080, fps: (60, 1) }, f, &png).unwrap();
        assert!(std::fs::metadata(&png).unwrap().len() > 1000);
    }
}
