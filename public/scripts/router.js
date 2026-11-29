const FetchRouter = function() {
  const _routes = {
    get: [],
    post: []
  };

  this.parseRoute = function(path) {
    this.parseGroups = function(loc) {
      var nameRegexp = new RegExp(":([^/.\\\\]+)", "g");
      var newRegexp = "" + loc;
      var groups = {};
      var matches = null;
      var i = 0;

      while ((matches = nameRegexp.exec(loc))) {
        groups[matches[1]] = i++;
        newRegexp = newRegexp.replace(matches[0], "([^/.\\\\]+)");
      }

      return { groups: groups, regexp: new RegExp(newRegexp) };
    };

    return this.parseGroups(path);
  };

  var matchRoute = function(url, type) {
    const filteredType = String(type || '').toLowerCase();

    if (!(filteredType in _routes)) {
      return undefined;
    }

    for (let i = 0; i < _routes[filteredType].length; i++) {
      const route = _routes[filteredType][i];
      const urlMatchProperty = route.options.urlMatchProperty;
      const urlPart = (urlMatchProperty && urlMatchProperty in url) ? url[urlMatchProperty] : url.toString();
      if (route.regex.regexp.global) {
        route.regex.regexp.lastIndex = 0;
      }
      const routeMatch = route.regex.regexp.exec(urlPart);

      if (!routeMatch) continue;

      var params = {};
      for (var g in route.regex.groups) {
        var group = route.regex.groups[g];
        params[g] = routeMatch[group + 1];
      }

      return {
        callback: route.callback,
        options: route.options,
        params: params
      };
    }

    return undefined;
  };

  this.registerRoute = function(method, route, handler, options) {
    const normalizedMethod = String(method || 'get').toLowerCase();
    if (!_routes[normalizedMethod]) {
      _routes[normalizedMethod] = [];
    }

    let regex;
    if (route instanceof RegExp) {
      regex = { regexp: route, groups: {} };
    } else if (typeof route === "string") {
      regex = this.parseRoute(route);
    } else {
      throw new TypeError("Route must be a string or RegExp");
    }

    _routes[normalizedMethod].push({ regex: regex, callback: handler, options: options || {} });
  };

  this.get = function(route, handler, options) {
    this.registerRoute("get", route, handler, options);
  };

  this.post = function(route, handler, options) {
    this.registerRoute("post", route, handler, options);
  };

  this.findRoute = function(url, type) {
    return matchRoute(url, type);
  };
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { FetchRouter: FetchRouter };
} else {
  const router = new FetchRouter();
  self.router = router;

  self.addEventListener('fetch', function(event) {
    const url = new URL(event.request.url);
    const method = event.request.method;
    const executor = router.findRoute(url, method);

    if (executor) {
      executor.callback(event, { params: executor.params });
    }
  });
}
