use sbe_lib::model::Project;
use sbe_lib::store;
use serde_json::Value;

const FIXTURE: &str = include_str!("fixtures/project.sbeproj");

/// JSON equality that treats 1 and 1.0 as the same number.
fn same(a: &Value, b: &Value, path: &str) {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            assert!((x.as_f64().unwrap() - y.as_f64().unwrap()).abs() < 1e-9, "number mismatch at {path}: {x} vs {y}")
        }
        (Value::Object(x), Value::Object(y)) => {
            let mut kx: Vec<_> = x.keys().collect();
            let mut ky: Vec<_> = y.keys().collect();
            kx.sort();
            ky.sort();
            assert_eq!(kx, ky, "key mismatch at {path}");
            for k in kx {
                same(&x[k], &y[k], &format!("{path}.{k}"));
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            assert_eq!(x.len(), y.len(), "length mismatch at {path}");
            for (i, (p, q)) in x.iter().zip(y).enumerate() {
                same(p, q, &format!("{path}[{i}]"));
            }
        }
        _ => assert_eq!(a, b, "value mismatch at {path}"),
    }
}

#[test]
fn ts_fixture_round_trips_without_loss() {
    let project: Project = serde_json::from_str(FIXTURE).expect("fixture parses");
    project.validate().expect("fixture is valid");
    let back = serde_json::to_value(&project).unwrap();
    same(&serde_json::from_str(FIXTURE).unwrap(), &back, "$");
}

#[test]
fn save_then_load() {
    let project: Project = serde_json::from_str(FIXTURE).unwrap();
    let dir = std::env::temp_dir().join(format!("sbe-test-{}", std::process::id()));
    let path = dir.join("fixture.sbeproj");
    store::save(project.clone(), &path).unwrap();
    store::save(project, &path).unwrap();
    assert!(path.with_extension("sbeproj.bak").exists());
    let loaded = store::load(&path).unwrap();
    assert_eq!(loaded.clips.len(), 3);
    assert_eq!(store::list(&dir).unwrap().len(), 1);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn rejects_wrong_extension() {
    let project: Project = serde_json::from_str(FIXTURE).unwrap();
    assert!(store::save(project, std::path::Path::new("x.json")).is_err());
}
